// Background work for the CMA Builder. Collection never runs inside an HTTP request: the API
// enqueues a job and returns at once; the worker (or the API cron, for providers that don't need a
// browser) runs it. Every status change is conditional, so a cancel always wins over a running job.
import { hostname } from "node:os";
import { config } from "../../config/index.js";
import { putObject, readReportObject, reportObjectExists } from "../../integrations/storage/storage.client.js";
import { logger } from "../../utils/logger.js";
import { listingInfoById } from "../listings/listing.service.js";
import type { CmaReportRow } from "./cma-builder.model.js";
import { mailCollectionFailed, mailMarketChanged, mailReadyForReview } from "./cma-builder.mail.js";
import * as repo from "./cma-builder.repository.js";
import { enqueueUnique } from "../jobs/job.service.js";
import { wakeWorker } from "./worker-wake.js";
import { audit, consistent, JOB_COLLECT, JOB_COLLECT_BROWSER, recalc, refresh, snapshot } from "./cma-builder.service.js";
import { isLease, type ReportStatus } from "./cma-builder.types.js";
import { engineComps } from "./cma-builder.view.js";
import { applyFilters, normalizeBatch } from "./engine/normalize.js";
import { analyze, autoSelect } from "./engine/valuation.js";
import { providerById } from "./providers/index.js";
import { CancelledError, ProviderError } from "./providers/provider.types.js";
import { addressKey, research } from "../property-intelligence/research.js";
import { PUBLIC_RECORDS, researchCounty, subjectForAnalysis } from "../property-intelligence/review.js";
import { collectPortals, portalsEnabled } from "../property-intelligence/portals/portal.collect.js";
import { PORTAL_SITES, type PortalSite } from "../property-intelligence/portals/portal.types.js";
import { findListingById, updateListing } from "../listings/listing.repository.js";
import { renderReportPdf, renderReportPowerPoint, reportExportKey, type ReportFormat } from "./report-export.js";
import { loadReportAgent } from "./report-images.js";

const STALE_MINUTES = 20;
const MAX_COLLECT_ATTEMPTS = 3;
const nowIso = () => new Date().toISOString();

/** Moves a report to the next stage only if it is still in an expected one (cancel wins). */
async function advance(r: CmaReportRow, from: ReportStatus[], to: ReportStatus, note: string, extra: Parameters<typeof repo.updateReport>[1] = {}) {
  const fresh = (await repo.findReport(r.id)) ?? r;
  const updated = await repo.updateReport(r.id, { status: to, progressNote: note, stages: [...fresh.stages, { stage: to, at: nowIso(), note }], ...extra }, from);
  if (!updated) throw new CancelledError();
  return updated;
}

/** Collects, normalizes and analyzes one report. Never throws for provider problems: it records them. */
export async function runCollect(payload: Record<string, unknown>): Promise<void> {
  const reportId = String(payload.reportId ?? "");
  let report = await repo.findReport(reportId);
  if (!report) return;
  const stale = ["collecting", "normalizing", "analyzing"].includes(report.status) && Date.now() - report.updatedAt.getTime() > STALE_MINUTES * 60_000;
  if (report.status !== "queued" && !stale) return; // cancelled, already done, or another run has it
  const provider = providerById(report.provider);
  const log = (level: "info" | "warn" | "error", message: string, meta?: Record<string, unknown>) =>
    repo.insertLog({ reportId, listingId: report!.listingId, kind: "collection", level, stage: report!.status, provider: report!.provider, message: message.slice(0, 1000), meta });
  const listing = await listingInfoById(report.listingId);
  if (!provider || !listing) {
    await repo.updateReport(reportId, { status: "failed", errorMessage: "The data source or listing no longer exists." }, ["queued", "collecting", "normalizing", "analyzing"]);
    return;
  }

  if (provider.isFixture && !provider.availability().available) {
    await repo.updateReport(reportId, {
      status: "failed",
      errorMessage: "Choose a real comparable source to continue collecting.",
    }, [report.status as ReportStatus]);
    return;
  }

  // Cancellation: poll the status; an agent's cancel aborts the provider (and closes the browser).
  const controller = new AbortController();
  const poll = setInterval(() => {
    void repo.findReport(reportId).then(r => {
      if (!r || r.status === "cancelled") controller.abort();
    }).catch(e => logger.warn("Unable to check CMA cancellation", { reportId, error: String(e) }));
  }, 3000);
  poll.unref();
  const started = Date.now();
  try {
    report = await advance(report, [report.status as ReportStatus], "collecting", `Collecting from ${provider.label}`, { collectAttempts: report.collectAttempts + 1, errorMessage: null });
    let publicCandidates: Awaited<ReturnType<typeof research>>["candidates"] = [];
    let portalCandidates: NonNullable<NonNullable<CmaReportRow["content"]["portals"]>["candidates"]> = [];
    try {
      const key = addressKey(listing.address);
      const maxAge = config.cmaBuilder.researchCacheHours * 3600_000;
      const prior = payload.refreshResearch === true ? undefined : (await repo.listReports(report.listingId)).map(r => r.content.research).find(r =>
        r?.status === "complete" && r.addressKey === key && Date.now() - Date.parse(r.collectedAt) < maxAge,
      );
      // A listing saved with only its street ("5950 S Sangamon St") can't be geocoded: borrow city/state/ZIP
      // from the CMA subject for the same address.
      const s = report.subject;
      const lookup = listing.address.includes(",") || addressKey(s.address) !== key ? listing.address
        : [listing.address, s.city, [s.state, s.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
      const intelligence = prior ?? await research(listing.address, controller.signal, async note => {
        await repo.updateReport(reportId, { progressNote: note }, ["collecting"]);
      }, lookup);
      controller.signal.throwIfAborted();
      await log(intelligence.status === "complete" || intelligence.status === "partial" ? "info" : "warn",
        `Property research ${prior ? "reused from cache" : "ran"}: ${intelligence.status}, ${intelligence.county?.name ?? "no county"}, ${intelligence.candidates.length} public-record sales found`,
        { lookup, issues: intelligence.issues });
      const currentListing = await listingInfoById(report.listingId);
      if (currentListing && addressKey(currentListing.address) === intelligence.addressKey && addressKey(report.subject.address) === intelligence.addressKey) {
        const subject = { ...report.subject };
        const lat = intelligence.facts.latitude?.value;
        const lng = intelligence.facts.longitude?.value;
        if (typeof lat === "number" && typeof lng === "number") {
          subject.lat ??= lat;
          subject.lng ??= lng;
        }
        const content = { ...report.content, research: intelligence, researchApprovals: prior && report.content.research?.collectedAt === prior.collectedAt ? report.content.researchApprovals : [] };
        const updated = await repo.updateReport(reportId, { content, subject }, ["collecting"]);
        if (!updated) throw new CancelledError();
        report = updated;
        // A lease CMA compares rents: recorded sales aren't comparables for it.
        publicCandidates = isLease(report.content) ? [] : intelligence.candidates;
      } else {
        await log("warn", "Property research was skipped because the listing and CMA addresses differ.");
      }
    } catch (error) {
      if (controller.signal.aborted || error instanceof CancelledError) throw new CancelledError();
      await log("warn", "Property research did not finish. Continuing the CMA.", { error: String(error) });
    }
    // Zillow, Redfin and Realtor.com: one Firecrawl page each (1 credit), reused for CMA_PORTAL_CACHE_HOURS.
    try {
      if (portalsEnabled()) {
        const key = addressKey(listing.address);
        const maxAge = config.cmaPortals.cacheHours * 3600_000;
        const prior = payload.refreshPortals === true ? undefined : (await repo.listReports(report.listingId)).map(r => r.content.portals).find(p =>
          p && p.addressKey === key && Date.now() - Date.parse(p.collectedAt) < maxAge && p.pages.some(pg => pg.ok),
        );
        const row = await findListingById(report.listingId);
        const links: Partial<Record<PortalSite, string>> = {};
        for (const site of PORTAL_SITES) {
          const v = report.content.portalLinks?.[site] ?? (row?.links as Record<string, string | undefined> | undefined)?.[site];
          if (v) links[site] = v;
        }
        const pinFact = report.content.research?.facts.pin?.value;
        const portals = prior ?? await collectPortals({
          reportId,
          listingId: report.listingId,
          address: listing.address.includes(",") ? listing.address : [report.subject.address, report.subject.city, [report.subject.state, report.subject.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "),
          links,
          pin: pinFact ? String(pinFact) : undefined,
          cookCounty: researchCounty(report.content.research).name === "Cook County",
          subject: report.subject as unknown as Record<string, unknown>,
          signal: controller.signal,
          progress: async note => void (await repo.updateReport(reportId, { progressNote: note.slice(0, 200) }, ["collecting"])),
        });
        controller.signal.throwIfAborted();
        // Keep the links the search found (only where the listing has none), so later CMAs skip the search.
        const found = prior ? undefined : portals.discovered?.links;
        if (row && found && Object.keys(found).length) {
          const current = (row.links ?? {}) as Record<string, string | undefined>;
          const add = Object.fromEntries(Object.entries(found).filter(([site, url]) => url && !current[site]));
          if (Object.keys(add).length) {
            await updateListing(row.id, { links: { ...row.links, ...add } }).catch(e => logger.warn("cma portals: links not saved", { error: String(e) }));
            await log("info", `Found online: ${Object.keys(add).join(", ")} (saved on the listing)`, { query: portals.discovered?.query, links: add });
          }
        }
        // Fill subject facts the agent left empty (never overwrite theirs), first portal that has them.
        const ok = portals.pages.filter(pg => pg.ok);
        const pick = <K extends "beds" | "baths" | "sqft" | "lotSqft" | "yearBuilt" | "lat" | "lng">(k: K) => ok.map(pg => pg.facts[k]).find(v => typeof v === "number");
        const subject = { ...report.subject };
        subject.beds ??= pick("beds") ?? null;
        subject.baths ??= pick("baths") ?? null;
        subject.sqft ??= pick("sqft") ?? null;
        subject.lotSqft ??= pick("lotSqft") ?? null;
        subject.yearBuilt ??= pick("yearBuilt") ?? null;
        subject.lat ??= pick("lat") ?? null;
        subject.lng ??= pick("lng") ?? null;
        subject.mlsNumber ??= ok.map(pg => pg.facts.mlsNumber).find(Boolean) ?? null;
        const updated = await repo.updateReport(reportId, { subject, content: { ...report.content, portals, shareComparablePhotos: report.content.portals?.collectedAt === portals.collectedAt ? report.content.shareComparablePhotos : undefined } }, ["collecting"]);
        if (!updated) throw new CancelledError();
        report = updated;
        // The homes a portal lists next to this one are sale comparables; a lease CMA uses only the rentals provider.
        portalCandidates = isLease(report.content) ? [] : (portals.candidates ?? []);
        await log("info", `Portal data ${prior ? "reused (fetched " + prior.collectedAt.slice(0, 16).replace("T", " ") + ")" : "collected"}: ${ok.map(pg => pg.site).join(", ") || "none"} · ${prior ? 0 : portals.creditsUsed} Firecrawl credit(s) · ${portalCandidates.length} portal comparable(s)`, { notes: portals.notes, perSite: Object.fromEntries(portals.pages.map(pg => [pg.site, pg.comps.length])), worker: `${hostname()} pid ${process.pid}` });
      }
    } catch (error) {
      if (controller.signal.aborted || error instanceof CancelledError) throw new CancelledError();
      await log("warn", "Portal data did not finish. Continuing the CMA.", { error: String(error) });
    }

    await repo.updateReport(reportId, { progressNote: `Preparing CMA · ${provider.label}` }, ["collecting"]);
    await log("info", `Collection started (${provider.label}, attempt ${report.collectAttempts})`);
    const raw = await provider.collect({
      subject: subjectForAnalysis(report.subject, report.content),
      params: report.params,
      signal: controller.signal,
      log,
      progress: async note => {
        await repo.updateReport(reportId, { progressNote: note.slice(0, 200) }, ["collecting"]);
      },
    });
    await log("info", `Received ${raw.length} records in ${Math.round((Date.now() - started) / 1000)} s`);

    report = await advance(report, ["collecting"], "normalizing", "Cleaning and de-duplicating records");
    const { comps, rejected, duplicates } = normalizeBatch(raw, report.subject);
    const { kept, filteredOut } = applyFilters(comps, report.params);
    if (rejected.length) await log("warn", `${rejected.length} record(s) rejected`, { sample: rejected.slice(0, 10) });
    await log("info", `${kept.length} comparables kept (${duplicates} duplicates merged, ${filteredOut} outside the search filters)`);
    const previousPublic = new Map((await repo.listComps(reportId)).filter(c => c.source === PUBLIC_RECORDS).map(c => [c.dedupeKey, c]));
    const previousPortal = new Map((await repo.listComps(reportId)).filter(c => (PORTAL_SITES as readonly string[]).includes(c.source)).map(c => [c.dedupeKey, c]));
    await repo.deleteCollectedComps(reportId);
    const collectedAt = new Date();
    await repo.insertComps(kept.map(c => ({ reportId, source: provider.id, manual: false, isFixture: provider.isFixture, ...c, imageUrl: provider.redistributable ? c.imageUrl : null, selected: false, adjustments: [], collectedAt })));

    const publicComps = normalizeBatch(publicCandidates, report.subject).comps
      .filter(c => c.distanceMi !== null && c.distanceMi <= report!.params.radiusMi)
      .filter(c => c.sqft == null || report!.subject.sqft == null || Math.abs(c.sqft - report!.subject.sqft) <= report!.subject.sqft * 0.35)
      .sort((a, b) => (a.distanceMi ?? Infinity) - (b.distanceMi ?? Infinity) || (b.soldDate ?? "").localeCompare(a.soldDate ?? ""))
      .slice(0, 30);
    await repo.insertComps(publicComps.map(c => ({
      reportId, ...c, source: PUBLIC_RECORDS, manual: false, isFixture: false, selected: previousPublic.get(c.dedupeKey)?.selected ?? false,
      adjustments: previousPublic.get(c.dedupeKey)?.adjustments ?? [], collectedAt,
    })));
    // Comparables the portals list (sale dates confirmed): kept unless a source above already has the same home.
    const taken = new Set([...kept.map(c => c.dedupeKey), ...publicComps.map(c => c.dedupeKey)]);
    const portalRows = PORTAL_SITES.flatMap(site => {
      const batch = normalizeBatch(portalCandidates.filter(c => c.site === site), report!.subject).comps
        .filter(c => c.distanceMi === null || c.distanceMi <= Math.max(report!.params.radiusMi, 1))
        .filter(c => !taken.has(c.dedupeKey));
      batch.forEach(c => taken.add(c.dedupeKey));
      return batch.map(c => ({
        reportId, ...c, source: site, manual: false, isFixture: false, selected: previousPortal.get(c.dedupeKey)?.selected ?? false,
        adjustments: previousPortal.get(c.dedupeKey)?.adjustments ?? [], collectedAt,
      }));
    });
    if (portalRows.length) {
      await repo.insertComps(portalRows);
      await log("info", `${portalRows.length} portal comparable(s) added (Zillow / Redfin / Realtor.com)`);
    }
    if (publicCandidates.length) await log("info", `${publicComps.length} public-record comparables added (of ${publicCandidates.length} found; the rest are outside the ${report.params.radiusMi} mi radius or ±35% of the home's size)`);

    report = await advance(report, ["normalizing"], "analyzing", "Scoring comparables and calculating");
    const all = await repo.listComps(reportId);
    const keepManual = all.filter(c => (c.manual || c.source === PUBLIC_RECORDS || (PORTAL_SITES as readonly string[]).includes(c.source)) && c.selected).map(c => c.id);
    const prelim = analyze(subjectForAnalysis(report.subject, report.content), engineComps(report.content, all), report.params, report.analysis?.settings);
    await repo.setSelection(reportId, [...new Set([...autoSelect(prelim, engineComps(report.content, all)), ...keepManual])]);
    report = await recalc(report);
    report = await advance(report, ["analyzing"], "ready_for_review", report.analysis?.status === "ok" ? "Ready for your review" : `Ready for review: not enough ${isLease(report.content) ? "rentals" : "sold comparables"} for a value yet`, { dataCollectedAt: collectedAt });
    // A report already available for review can be re-queued while these finish.
    // Failures here must never change the status of that new collection run.
    const followUps = await Promise.allSettled([snapshot(report, all), log("info", "Collection finished"), notifyDone(report, listing)]);
    for (const result of followUps) {
      if (result.status === "rejected") logger.warn("cma collection follow-up failed", { reportId, error: String(result.reason) });
    }
  } catch (e) {
    if (e instanceof CancelledError || controller.signal.aborted) {
      await log("info", "Collection cancelled");
      return;
    }
    const err = e instanceof Error ? e : new Error(String(e));
    const agentMessage = err instanceof ProviderError ? err.agentMessage : "Something went wrong while collecting comparables.";
    await log("error", err.message, { name: err.name, blocked: err instanceof ProviderError ? err.blocked : undefined });
    logger.warn("cma collect failed", { reportId, provider: provider.id, error: err.message });
    const current = await repo.findReport(reportId);
    // Unexpected (non-provider) errors get a few job-level retries; provider errors already retried inside.
    const retryJob = !(err instanceof ProviderError) && (current?.collectAttempts ?? 0) < MAX_COLLECT_ATTEMPTS;
    if (retryJob) {
      await repo.updateReport(reportId, { status: "queued", progressNote: "Retrying after an error" }, ["collecting", "normalizing", "analyzing"]);
      throw err; // the job runner waits and runs it again
    }
    const failed = await repo.updateReport(reportId, { status: "failed", errorMessage: agentMessage, progressNote: "Collection stopped", stages: [...(current?.stages ?? []), { stage: "failed", at: nowIso(), note: agentMessage }] }, ["queued", "collecting", "normalizing", "analyzing"]);
    if (failed) await mailCollectionFailed({ to: failed.requestedByEmail, listingId: failed.listingId, address: listing.address, message: agentMessage }).catch(() => {});
  } finally {
    clearInterval(poll);
  }
}

async function notifyDone(r: CmaReportRow, listing: { address: string }) {
  const cmp = r.analysis?.comparedToPublished;
  if (r.trigger === "refresh") {
    // Weekly refresh: only bother the agent when the value moved past the threshold.
    if (cmp?.changePct != null && Math.abs(cmp.changePct) >= config.cmaBuilder.refreshThresholdPct && cmp.previousValue && r.analysis?.estimatedValue) {
      await mailMarketChanged({ to: r.requestedByEmail, listingId: r.listingId, address: listing.address, previous: cmp.previousValue, next: r.analysis.estimatedValue, changePct: cmp.changePct, newSales: cmp.newSales });
    }
    return;
  }
  await mailReadyForReview({
    to: r.requestedByEmail,
    listingId: r.listingId,
    reportId: r.id,
    address: listing.address,
    version: r.version,
    soldCount: r.analysis?.sold.count ?? 0,
    estimate: r.analysis?.estimatedValue ?? null,
    insufficient: r.analysis?.status !== "ok",
  }).catch(e => logger.warn("cma ready mail failed", { error: String(e) }));
}

async function buildPdf(report: CmaReportRow) {
  const listing = await listingInfoById(report.listingId);
  if (!listing) throw new Error("CMA listing is unavailable.");
  const [comps, agent] = await Promise.all([repo.listComps(report.id), loadReportAgent(listing.agentEmail)]);
  return renderReportPdf(consistent(report, comps), comps, listing, agent);
}

const pdfRenders = new Map<string, Promise<Buffer>>();

function renderPdfOnce(report: CmaReportRow, key: string, store: boolean) {
  const current = pdfRenders.get(key);
  if (current) return current;
  const render = (async () => {
    if (store) {
      const existing = await readReportObject(`${key}.pdf`);
      if (existing) return existing;
    }
    const file = await buildPdf(report);
    if (store) {
      await putObject(`${key}.pdf`, file, "application/pdf", AbortSignal.timeout(20_000));
      if (report.publishedAt) {
        await repo.updateReport(report.id, { pdfKey: `${key}.pdf`, pdfRenderedAt: new Date() }, ["published", "superseded"]);
        await audit(report, null, `PDF rendered for version ${report.version}`);
      }
    }
    return file;
  })().finally(() => pdfRenders.delete(key));
  pdfRenders.set(key, render);
  return render;
}

/** Direct export for installations without an object-storage bucket. */
export async function renderReportDownload(report: CmaReportRow, format: ReportFormat) {
  const pdf = await renderPdfOnce(report, reportExportKey(report), false);
  return format === "pdf" ? pdf : renderReportPowerPoint(pdf);
}

/** Export a requested file, or both for a job queued before format-specific exports. */
export async function runRenderPdf(payload: Record<string, unknown>): Promise<void> {
  const report = await repo.findReport(String(payload.reportId ?? ""));
  if (!report || !["ready_for_review", "draft", "published", "superseded"].includes(report.status)) return;
  const key = reportExportKey(report);
  const format = payload.format === "pdf" || payload.format === "pptx" ? payload.format : null;
  if (payload.exportKey && payload.exportKey !== (format ? `${key}.${format}` : key)) return;
  if (!config.storage.isConfigured) return;
  if (format && await reportObjectExists(`${key}.${format}`)) return;
  const pdf = await renderPdfOnce(report, key, true);
  if (format !== "pdf" && !(await reportObjectExists(`${key}.pptx`))) {
    const file = await renderReportPowerPoint(pdf);
    await putObject(`${key}.pptx`, file, "application/vnd.openxmlformats-officedocument.presentationml.presentation", AbortSignal.timeout(20_000));
  }
}

/** Weekly: a new draft version for every published CMA on a live listing. Never publishes. */
export async function runWeeklyRefresh() {
  const reports = await repo.publishedOnLiveListings();
  let started = 0;
  let skipped = 0;
  for (const r of reports) {
    const provider = providerById(r.provider);
    if (!provider || provider.kind === "manual" || !provider.availability().available) {
      skipped++;
      continue;
    }
    try {
      await refresh(null, r.id, { trigger: "refresh" });
      started++;
    } catch (e) {
      skipped++;
      logger.warn("cma weekly refresh skipped", { reportId: r.id, error: String(e) });
    }
  }
  return { candidates: reports.length, started, skipped };
}

/** Reports stuck mid-collection (a worker that died) go back to the queue once, then fail. */
export async function recoverStale() {
  const stuck = await repo.staleActive(STALE_MINUTES);
  for (const r of stuck) {
    if (r.collectAttempts >= MAX_COLLECT_ATTEMPTS) {
      await repo.updateReport(r.id, { status: "failed", errorMessage: "Collection didn't finish. Retry, or add comparables by hand." }, ["collecting", "normalizing", "analyzing"]);
    } else if (await repo.updateReport(r.id, { status: "queued", progressNote: "Restarting after an interruption" }, ["collecting", "normalizing", "analyzing"])) {
      if (await enqueueUnique(providerById(r.provider)?.needsBrowser ? JOB_COLLECT_BROWSER : JOB_COLLECT, { reportId: r.id }, "reportId")) await wakeWorker("recover");
    }
  }
  const orphaned = await repo.failOrphanedQueuedReports(STALE_MINUTES, [JOB_COLLECT, JOB_COLLECT_BROWSER]);
  return { recovered: stuck.length, failedOrphaned: orphaned.length };
}
