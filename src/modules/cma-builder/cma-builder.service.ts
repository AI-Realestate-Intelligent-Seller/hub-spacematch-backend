// CMA Builder rules: request → background collection → agent review → publish to the seller page.
// Access: the listing's agent, or admins/ops (same rule as the listings module). Published versions
// are frozen; any change after publishing starts a new draft version.
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { logger } from "../../utils/logger.js";
import { reportObjectExists, signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { randomString } from "../../utils/id.js";
import { cmaQuota, factsForStreet, overLimitNote } from "../cma/cma.service.js";
import { mailApprovalNeeded } from "../cma/cma.mail.js";
import { notify } from "../notifications/notification.service.js";
import { findReportAgentProfile, listEmailsByRoles } from "../users/user.service.js";
import { listUsers } from "../users/user.repository.js";
import { formatFreeAddress } from "../../shared/address.js";
import { mailCmaShared } from "./cma-builder.mail.js";
import { enqueue, enqueueUnique, latestExportJob, latestReportJob, saveReportJobResult } from "../jobs/job.service.js";
import { listingIdForToken, listingInfoById, manageableListing, marketingActivity } from "../listings/listing.service.js";
import { addressKey } from "../property-intelligence/research.js";
import * as listingRepo from "../listings/listing.repository.js";
import { canShareComparablePhotos, comparablePhotoKey, loadReportAgent, loadReportImages } from "./report-images.js";
import { portalsEnabled } from "../property-intelligence/portals/portal.collect.js";
import { PUBLIC_RECORDS, subjectForAnalysis } from "../property-intelligence/review.js";
import type { CmaComparableRow, CmaReportRow } from "./cma-builder.model.js";
import * as repo from "./cma-builder.repository.js";
import { type Adjustment, type Analysis, OPEN_STATUSES, type PropertyType, type ReportStatus, type SearchParams, type SubjectProperty, isLease, reportTypeOf }  from "./cma-builder.types.js";
import type { AddCompInput, PatchCompInput, PatchReportInput, RequestInput } from "./cma-builder.validation.js";
import { compView, finalValue, hasFixtureAnalysis, type ListingInfo, listingStatus, realComparableReport, recommendedRange, reportSummary, sellerReport, sellerState, engineComps } from "./cma-builder.view.js";
import { csvToRaw } from "./engine/csv.js";
import { type NormalizedComparable, normalizeBatch, normalizeOne, type RawComparable } from "./engine/normalize.js";
import { analyze, autoSelect } from "./engine/valuation.js";
import { providerById, providerList } from "./providers/index.js";
import { renderReportHtml } from "./report-html.js";
import { reportExportKey, type ReportFormat } from "./report-export.js";
import { wakeWorker } from "./worker-wake.js";
import { firecrawlConfigured } from "../../integrations/firecrawl/firecrawl.client.js";
import { comparableListing, fetchComparableDetails, savedComparableDetails } from "./comparable-details.js";
import { can } from "../../shared/permissions.js";

/** The rental comparables source (providers/rentals.provider.ts) and what a lease CMA may use. */
export const RENTALS = "rentals";
export const LEASE_PROVIDERS = [RENTALS, "manual"];
export const JOB_COLLECT = "cmaBuilder.collect"; // API-safe providers (run by the API cron or the worker)
export const JOB_ENRICH_COMPARABLES = "cmaBuilder.enrichComparables";
export const JOB_COLLECT_BROWSER = "cmaBuilder.collectBrowser"; // Chromium: worker only
export const JOB_RENDER_PDF = "cmaBuilder.renderPdf"; // PDF and PowerPoint: worker only

const EDITABLE: ReportStatus[] = ["ready_for_review", "draft"];
const isStaff = (u: AuthUser) => u.role === "admin" || u.role === "ops";
const nowIso = () => new Date().toISOString();

/** Postgres unique violation (Drizzle wraps the driver error in `cause`). */
const isUniqueViolation = (e: unknown) => {
  const x = e as { code?: string; cause?: { code?: string } };
  return x?.code === "23505" || x?.cause?.code === "23505";
};

// ---------- Access ----------

async function listingFor(actor: AuthUser, listingId: string): Promise<ListingInfo> {
  const { listing: l, address } = await manageableListing(actor, listingId);
  return { id: l.id, address, priceCents: l.priceCents, status: l.status, agentName: l.agentName, agentEmail: l.agentEmail, photoUrl: l.photoUrl };
}

async function reportFor(actor: AuthUser, reportId: string): Promise<{ report: CmaReportRow; listing: ListingInfo }> {
  const report = await repo.findReport(reportId);
  if (!report) throw notFound("CMA not found.");
  const listing = await listingFor(actor, report.listingId).catch(() => {
    throw notFound("CMA not found.");
  });
  return { report, listing };
}

function requireEditable(r: CmaReportRow) {
  if (r.status === "published" || r.status === "superseded") throw conflict("This version is published and can't be changed. Start a new version (Refresh) to make changes.");
  if (!EDITABLE.includes(r.status as ReportStatus)) throw conflict("This CMA is still collecting data. Wait until it's ready for review.");
}

export async function audit(r: Pick<CmaReportRow, "id" | "listingId">, actor: AuthUser | null, message: string, meta?: Record<string, unknown>) {
  await repo.insertLog({ reportId: r.id, listingId: r.listingId, kind: "audit", level: "info", message, actorEmail: actor?.email ?? "system", meta });
}

// ---------- Recalculation ----------

/** Re-runs the engine on the report's current comparables and saves the result. */
export async function recalc(report: CmaReportRow, comps?: CmaComparableRow[]): Promise<CmaReportRow> {
  const rows = comps ?? (await repo.listComps(report.id));
  const analysis: Analysis = analyze(subjectForAnalysis(report.subject, report.content), engineComps(report.content, rows), report.params, report.analysis?.settings);
  analysis.comparedToPublished = await compareToPublished(report, rows, analysis);
  return (await repo.updateReport(report.id, { analysis }))!;
}

async function compareToPublished(report: CmaReportRow, comps: CmaComparableRow[], analysis: Analysis, db?: Pick<ReturnType<typeof getOrm>, "select">): Promise<Analysis["comparedToPublished"]> {
  // Only the same kind of report: a buyer offer review isn't the seller's last price, and the other way round.
  const kind = reportTypeOf(report.content);
  const pub = (await repo.listReports(report.listingId, db)).find(r => r.id !== report.id && (r.status === "published" || r.status === "superseded") && r.version < report.version && reportTypeOf(r.content) === kind);
  if (!pub) return null;
  const previousComps = await repo.listComps(pub.id, db);
  const prevKeys = new Set(previousComps.filter(c => c.status === "sold").map(c => c.dedupeKey));
  const previousValue = finalValue(consistent(pub, previousComps));
  const next = report.override?.value ?? analysis.estimatedValue;
  return {
    reportId: pub.id,
    version: pub.version,
    previousValue,
    changePct: previousValue && next ? Math.round(((next - previousValue) / previousValue) * 1000) / 10 : null,
    newSales: comps.filter(c => c.status === "sold" && (c.source !== PUBLIC_RECORDS || c.selected) && !prevKeys.has(c.dedupeKey)).length,
  };
}

async function withoutFixtureAnalysis(report: CmaReportRow): Promise<CmaReportRow> {
  return hasFixtureAnalysis(report) ? realComparableReport(report, await repo.listComps(report.id)) : report;
}

// ---------- Providers, defaults and status ----------

export async function listRequests(actor: AuthUser) {
  const rows = await repo.listRequestSummaries(can(actor, "cma.manage") ? undefined : actor.email.toLowerCase());
  return rows.map(row => ({ ...row, providerLabel: providerById(row.provider)?.label ?? row.provider }));
}

export const providers = () => ({ items: providerList() });

const TYPE_FROM_FORM: Record<string, PropertyType> = { "Single-family": "single_family", Townhome: "townhome", Condo: "condo", "2–4 unit": "multi_2_4", Other: "other" };

/** "851 N Eagle St, Naperville, IL 60563" → parts. */
function splitAddress(address: string) {
  const [street = address, city, stateZip] = address.split(",").map(s => s.trim());
  const m = stateZip?.match(/^([A-Za-z]{2})\s*(\d{5})?/);
  return { street, city: city ?? null, state: m?.[1]?.toUpperCase() ?? null, zip: m?.[2] ?? null };
}

/** What the request dialog starts with: the listing's facts (plus any earlier CMA request for the
 *  same street), suggested search settings and the data sources that can run. */
export async function defaults(actor: AuthUser, listingId: string) {
  const l = await listingFor(actor, listingId);
  const parts = splitAddress(l.address);
  const [facts, reports] = await Promise.all([factsForStreet(actor, parts.street), repo.listReports(listingId)]);
  const last = reports.find(r => addressKey(r.subject.address) === addressKey(l.address));
  const n = (v?: string | null) => (v ? Number(v.replace(/[^\d.]/g, "")) || null : null);
  const subject: SubjectProperty = last
    ? { ...last.subject, askingPrice: l.priceCents == null ? last.subject.askingPrice : Math.round(l.priceCents / 100) }
    : {
        address: l.address,
        street: parts.street,
        city: parts.city ?? facts?.city ?? null,
        state: parts.state ?? facts?.state ?? null,
        zip: parts.zip ?? facts?.zip ?? null,
        propertyType: (facts && TYPE_FROM_FORM[facts.propertyType]) || "single_family",
        beds: n(facts?.beds),
        baths: facts ? (n(facts.bathsFull) ?? 0) + (n(facts.bathsHalf) ?? 0) * 0.5 || null : null,
        sqft: n(facts?.sqft),
        yearBuilt: n(facts?.yearBuilt),
        condition: (facts?.condition as SubjectProperty["condition"]) ?? null,
        askingPrice: l.priceCents == null ? null : Math.round(l.priceCents / 100),
        features: facts?.upgrades ?? [],
      };
  const sq = subject.sqft;
  const items = providerList();
  // Sale sources only: Portal rentals is chosen by the lease form itself.
  const firstAvailable = items.find(p => p.available && p.id !== "manual" && p.id !== RENTALS)?.id ?? "manual";
  const previousProvider = reports.find(r => addressKey(r.subject.address) === addressKey(l.address) && r.provider !== RENTALS && items.some(p => p.available && p.id === r.provider))?.provider;
  const params: SearchParams = last
    ? { ...last.params, provider: previousProvider ?? firstAvailable }
    : {
        radiusMi: 1,
        soldWithinDays: 180,
        sqftMin: sq ? Math.round((sq * 0.75) / 50) * 50 : null,
        sqftMax: sq ? Math.round((sq * 1.25) / 50) * 50 : null,
        bedsMin: subject.beds ? Math.max(0, subject.beds - 1) : null,
        bedsMax: subject.beds ? subject.beds + 1 : null,
        bathsMin: null,
        propertyTypes: [subject.propertyType],
        statuses: ["sold", "active", "pending"],
        instructions: null,
        provider: firstAvailable,
      };
  return {
    listing: { id: l.id, address: l.address, price: l.priceCents == null ? null : Math.round(l.priceCents / 100), status: l.status, photoUrl: l.photoUrl },
    subject,
    params,
    prefilledFrom: last ? `CMA version ${last.version}` : facts ? "An earlier CMA request for this address" : null,
    missing: (["beds", "baths", "sqft", "yearBuilt", "condition"] as const).filter(k => subject[k] == null),
    providers: items,
    // Saved links to the home on the portals (prefill), and whether portal data is on (Firecrawl key set).
    portalLinks: await (async () => {
      const links = ((await listingRepo.findListingById(l.id))?.links ?? {}) as Record<string, string | undefined>;
      return { zillow: links.zillow ?? "", redfin: links.redfin ?? "", realtor: links.realtor ?? "" };
    })(),
    portalsEnabled: portalsEnabled(),
  };
}

/** Status of the CMA for a listing (the listing page button polls this). */
export async function status(actor: AuthUser, listingId: string) {
  await listingFor(actor, listingId);
  const reports = await repo.listReports(listingId);
  const current = reports.find(r => OPEN_STATUSES.includes(r.status as ReportStatus)) ?? reports[0];
  const published = reports.find(r => r.status === "published");
  return {
    listingId,
    status: listingStatus(reports),
    current: current ? reportSummary(await withoutFixtureAnalysis(current)) : null,
    published: published ? reportSummary(await withoutFixtureAnalysis(published)) : null,
  };
}

// ---------- Request / lifecycle ----------

/** `fromRequest`: an older CMA request moved here (cma.dispatch.ts); it already passed the monthly limit. */
export async function request(actor: AuthUser, listingId: string, input: RequestInput, opts: { fromRequest?: boolean } = {}) {
  const l = await listingFor(actor, listingId);
  const provider = providerById(input.provider);
  if (!provider) throw badRequest("Unknown data source.");
  const avail = provider.availability();
  if (!avail.available) throw badRequest(avail.reason ?? `${provider.label} isn't available.`);
  // A lease analysis values the home on rent: only rental sources (or hand-entered comparables) fit it, and a
  // rental source never feeds a sale report.
  if (input.reportType === "lease" && !LEASE_PROVIDERS.includes(provider.id)) throw badRequest("A lease CMA uses Rental listings or Manual entry as its data source.");
  if (input.reportType !== "lease" && provider.id === RENTALS) throw badRequest("Rental listings are only for lease CMAs.");
  const open = await repo.findOpenReport(listingId);
  if (open) throw conflict(`A CMA for this listing is already ${open.status.replace(/_/g, " ")} (version ${open.version}). Open it instead of starting another.`);

  const { subject: subjectIn, portalLinks: linksIn, reportType, reportStyle, buyerName, ...rest } = input;
  const portalLinks = Object.fromEntries(Object.entries(linksIn ?? {}).filter(([, v]) => !!v)) as Record<string, string>;
  if (Object.keys(portalLinks).length) {
    // Saved on the listing too, so the next CMA (and the weekly refresh) reuse them.
    const row = await listingRepo.findListingById(listingId);
    if (row) await listingRepo.updateListing(listingId, { links: { ...row.links, ...portalLinks } });
  }
  const parts = splitAddress(subjectIn.address);
  const subject: SubjectProperty = { ...subjectIn, street: parts.street, city: subjectIn.city ?? parts.city, state: subjectIn.state ?? parts.state, zip: subjectIn.zip ?? parts.zip, features: subjectIn.features ?? [] };
  // Rentals come in as asking rents (active listings), so a lease search always keeps active records.
  const statuses: SearchParams["statuses"] = reportType === "lease" ? ["active"] : rest.statuses;
  const params: SearchParams = { ...rest, statuses, propertyTypes: rest.propertyTypes.length ? rest.propertyTypes : [subject.propertyType] };
  // Monthly limits (when an admin has them on): over the limit, the CMA waits for an admin and nothing is collected yet.
  const waitNote = opts.fromRequest ? null : overLimitNote(actor, await cmaQuota({ name: l.agentName, email: l.agentEmail }), l.agentName);
  const report = await createVersion({
    listing: l,
    actor,
    status: waitNote ? "approval" : "queued",
    provider: provider.id,
    params,
    subject,
    trigger: "request",
    progressNote: waitNote ?? "Waiting to resolve the listing address",
    content: {
      reportType: reportType ?? "seller",
      reportStyle: reportStyle ?? "full",
      ...(reportType === "buyer" && buyerName ? { buyerName } : {}),
      ...(Object.keys(portalLinks).length ? { portalLinks } : {}),
    },
  });
  if (waitNote) {
    await audit(report, actor, `Requested CMA version ${report.version} (${provider.label}); over the monthly limit, waiting for approval`);
    await mailApprovalNeeded({ agentName: l.agentName, address: l.address, note: waitNote }, await listEmailsByRoles(["admin"]));
    return { id: report.id, version: report.version, status: report.status, statusNote: waitNote };
  }
  await enqueueCollect(report.id, provider.needsBrowser);
  await audit(report, actor, `Requested CMA version ${report.version} (${provider.label})`);
  return { id: report.id, version: report.version, status: report.status };
}

async function createVersion(a: {
  listing: ListingInfo;
  actor: AuthUser | null;
  status: ReportStatus;
  provider: string;
  params: SearchParams;
  subject: SubjectProperty;
  trigger: "request" | "refresh" | "revision";
  basedOn?: CmaReportRow;
  progressNote?: string;
  copyPublished?: boolean;
  content?: Partial<CmaReportRow["content"]>;
}): Promise<CmaReportRow> {
  try {
    const values: Parameters<typeof repo.insertReport>[0] = {
      listingId: a.listing.id,
      version: await repo.nextVersion(a.listing.id),
      status: a.status,
      trigger: a.trigger,
      basedOnReportId: a.basedOn?.id ?? null,
      provider: a.provider,
      params: a.params,
      // A lease analysis keeps the asking monthly rent; a sale report takes the listing's price.
      subject: { ...a.subject, askingPrice: a.listing.priceCents == null || isLease(a.content ?? a.basedOn?.content) ? (a.subject.askingPrice ?? null) : Math.round(a.listing.priceCents / 100) },
      content: a.copyPublished ? a.basedOn?.content : { ...a.basedOn?.content, research: undefined, researchApprovals: undefined, portals: undefined, shareComparablePhotos: undefined, ...a.content },
      override: a.copyPublished ? a.basedOn?.override : undefined,
      dataCollectedAt: a.copyPublished ? a.basedOn?.dataCollectedAt : undefined,
      analysis: null,
      stages: [{ stage: a.status, at: nowIso() }],
      progressNote: a.progressNote ?? null,
      askingPriceCents: a.listing.priceCents,
      requestedByUserId: a.actor?.id ?? null,
      requestedByEmail: a.actor?.email ?? a.basedOn?.requestedByEmail ?? a.listing.agentEmail,
      requestedByName: a.actor?.name ?? a.basedOn?.requestedByName ?? a.listing.agentName,
    };
    return a.copyPublished && a.basedOn ? await repo.copyReport(values, a.basedOn.id) : await repo.insertReport(values);
  } catch (e) {
    // The one-open-report index (or the version index) caught a double click or a second tab.
    if (isUniqueViolation(e)) throw conflict("A CMA for this listing was just started. Refresh to see it.");
    throw e;
  }
}

async function enqueueCollect(reportId: string, needsBrowser: boolean, refreshResearch = false, refreshPortals = false) {
  await enqueue(needsBrowser ? JOB_COLLECT_BROWSER : JOB_COLLECT, { reportId, refreshResearch, refreshPortals });
  await wakeWorker("collect");
}

// The status transition admits one caller. An older job may still be sending its
// completion notification, but the new run needs its own queue entry.
async function requeueCollect(reportId: string, needsBrowser: boolean, from: ReportStatus[], patch: Parameters<typeof repo.updateReport>[1], refreshResearch = false, refreshPortals = false) {
  const updated = await getOrm().transaction(async tx => {
    const row = await repo.updateReport(reportId, { ...patch, status: "queued", collectAttempts: 0 }, from, tx);
    if (row) await enqueue(needsBrowser ? JOB_COLLECT_BROWSER : JOB_COLLECT, { reportId, refreshResearch, refreshPortals }, new Date(), tx);
    return row;
  });
  if (updated) await wakeWorker("collect");
  return updated;
}

/** Portal data for the builder: photo links (signed) and per-site status; the raw comparables stay server-side. */
async function portalView(report: CmaReportRow) {
  const p = report.content.portals!;
  const photoUrls = await Promise.all(p.photos.map(ph => signedDownloadUrl(ph.key, 3600).catch(() => null)));
  return {
    collectedAt: p.collectedAt,
    creditsUsed: p.creditsUsed,
    notes: p.notes,
    county: p.county ?? null,
    factRows: p.factRows,
    photos: p.photos.map((ph, i) => ({ source: ph.source, url: photoUrls[i] })).filter(x => x.url),
    pages: p.pages.map(({ backup: _b, ...pg }) => ({ ...pg, photos: pg.photos.length, photoUrls: undefined })),
    discovered: p.discovered ?? null,
  };
}

export async function get(actor: AuthUser, reportId: string) {
  const { report: stored, listing } = await reportFor(actor, reportId);
  const [comps, logs, reports] = await Promise.all([repo.listComps(stored.id), repo.listLogs(stored.id, 60), repo.listReports(stored.listingId)]);
  const report = consistent(stored, comps);
  const provider = providerById(report.provider);
  const comparables = await Promise.all(comps.map(async c => {
    const key = comparablePhotoKey(report, c);
    return {
      ...compView(c, report.analysis, isLease(report.content)),
      hasReportPhoto: Boolean(key),
      photoUrl: key ? await signedDownloadUrl(key, 3600).catch(() => null) : null,
      listingDetails: savedComparableDetails(report, c),
    };
  }));
  return {
    ...reportSummary(report),
    listing,
    listingStatus: listingStatus(reports),
    params: report.params,
    subject: report.subject,
    analysis: report.analysis,
    override: report.override,
    content: { ...report.content, research: undefined, researchApprovals: undefined, portals: undefined, comparableDetails: undefined },
    portals: report.content.portals ? await portalView(report) : null,
    propertyResearch: report.content.research ? { ...report.content.research, candidates: undefined, approvals: report.content.researchApprovals ?? [] } : null,
    editable: EDITABLE.includes(report.status as ReportStatus),
    providerLabel: provider?.label ?? report.provider,
    providerNeedsBrowser: provider?.needsBrowser ?? false,
    comparables,
    // Collection steps and errors for the agent (never shown to sellers).
    activity: logs.map(l => ({ id: l.id, kind: l.kind, level: l.level, stage: l.stage, message: l.message, actorEmail: l.actorEmail, createdAt: l.createdAt })),
    canPublish: EDITABLE.includes(report.status as ReportStatus) && (report.analysis?.status === "ok" || !!report.override),
  };
}

export async function update(actor: AuthUser, reportId: string, input: PatchReportInput) {
  const { report } = await reportFor(actor, reportId);
  requireEditable(report);
  const patch: Parameters<typeof repo.updateReport>[1] = { status: "draft", reviewedByEmail: actor.email, reviewedByName: actor.name };
  if (report.status !== "draft") patch.stages = [...report.stages, { stage: "draft", at: nowIso() }];
  let needsRecalc = false;
  if (input.subject) {
    patch.subject = { ...report.subject, ...input.subject } as SubjectProperty;
    needsRecalc = true;
  }
  // A lease CMA's comparables are rentals (and a sale CMA's are sales): the type can't switch across.
  if (input.content?.reportType && (input.content.reportType === "lease") !== isLease(report.content)) {
    throw badRequest(isLease(report.content) ? "This is a lease CMA. Request a new CMA to value the home for sale." : "Request a lease CMA from the Lease CMA form to value the rent.");
  }
  if (input.content) patch.content = { ...report.content, ...input.content };
  if (input.researchApprovals !== undefined) {
    const research = report.content.research;
    if (!research || addressKey((patch.subject ?? report.subject).address) !== research.addressKey) throw conflict("The CMA address must match the researched listing address.");
    const approvals = [...new Set(input.researchApprovals)];
    if (approvals.some(key => !Object.hasOwn(research.facts, key) && key !== "sales" && key !== "assessments")) throw badRequest("Unknown property research item.");
    patch.content = { ...(patch.content ?? report.content), researchApprovals: approvals };

  }
  if (patch.subject && addressKey(patch.subject.address) !== addressKey(report.subject.address) && report.content.research) {
    throw conflict("Start a CMA for the corrected listing address to keep parcel records separate.");
  }
  if (input.override !== undefined) {
    patch.override = input.override ? { ...input.override, byEmail: actor.email, byName: actor.name, at: nowIso() } : null;
    await audit(report, actor, input.override ? `Overrode the value to $${input.override.value.toLocaleString("en-US")}: ${input.override.reason}` : "Removed the value override");
    needsRecalc = true;
  }
  if (input.settings && report.analysis) {
    patch.analysis = { ...report.analysis, settings: { ...report.analysis.settings, ...input.settings } };
    needsRecalc = true;
  }
  const updated = await repo.updateReport(reportId, patch, EDITABLE);
  if (!updated) throw conflict("This CMA changed while you were editing. Reload and try again.");
  if (needsRecalc) await recalc(updated);
  return get(actor, reportId);
}

/**
 * A read that lands between a comparable change and the recalculation that follows it would pair
 * new comparables with the old analysis. When any comparable is newer than the analysis, the view
 * is recomputed in memory (same engine, nothing saved), so a response is always self-consistent.
 */
export function consistent(report: CmaReportRow, comps: CmaComparableRow[]): CmaReportRow {
  const a = report.analysis;
  if (!a) return report;
  if (hasFixtureAnalysis(report)) return realComparableReport(report, comps);
  if (!EDITABLE.includes(report.status as ReportStatus)) return report;
  const computed = new Date(a.computedAt).getTime();
  const stale = comps.some(c => c.updatedAt.getTime() > computed) || a.scores.length !== comps.length;
  if (!stale) return report;
  const fresh = analyze(subjectForAnalysis(report.subject, report.content), engineComps(report.content, comps), report.params, a.settings);
  return { ...report, analysis: { ...fresh, comparedToPublished: a.comparedToPublished } };
}

/** Moves a report out of "ready for review" once the agent starts working on it. */
async function touchDraft(report: CmaReportRow, actor: AuthUser) {
  if (report.status === "ready_for_review") {
    await repo.updateReport(report.id, { status: "draft", reviewedByEmail: actor.email, reviewedByName: actor.name, stages: [...report.stages, { stage: "draft", at: nowIso() }] }, EDITABLE);
  }
}

// ---------- Comparables ----------

export async function comparables(actor: AuthUser, reportId: string) {
  const { report } = await reportFor(actor, reportId);
  const comps = await repo.listComps(report.id);
  const { analysis } = consistent(report, comps);
  return { items: comps.map(c => compView(c, analysis, isLease(report.content))) };
}

function manualRow(reportId: string, n: NormalizedComparable, source: "manual" | "csv") {
  return { reportId, source, manual: true, isFixture: false, ...n, selected: false, adjustments: [] as Adjustment[], collectedAt: new Date() };
}

export async function addComparable(actor: AuthUser, reportId: string, input: AddCompInput) {
  const { report } = await reportFor(actor, reportId);
  requireEditable(report);
  const r = normalizeOne(input as RawComparable, report.subject);
  if ("error" in r) throw badRequest(`This comparable can't be used: ${r.error}.`);
  const [row] = await repo.insertComps([{ ...manualRow(report.id, r.ok, "manual"), selected: true }]);
  if (!row) throw conflict("That property is already on this CMA.");
  await touchDraft(report, actor);
  await audit(report, actor, `Added comparable ${row.address} by hand`);
  const updated = await recalc((await repo.findReport(report.id))!);
  return compView(row, updated.analysis, isLease(report.content));
}

type EnrichmentProperty = {
  id: string;
  address: string;
  source: string;
  status: "verified" | "unreadable" | "unverified" | "skipped";
  changes: { listPrice?: number; originalListPrice?: number; listDate?: string; daysOnMarket?: number; features?: number; remarks?: boolean };
};
type EnrichmentResult = { attempted: number; updated: number; remaining: number; next: string | null; failed: number; properties?: EnrichmentProperty[] };

export async function comparableEnrichmentStatus(actor: AuthUser, reportId: string) {
  await reportFor(actor, reportId);
  const job = await latestReportJob(JOB_ENRICH_COMPARABLES, reportId);
  return job ? {
    id: job.id,
    status: job.status,
    retrying: job.status === "queued" && Boolean(job.lastError),
    result: job.status === "done" ? job.payload.result as EnrichmentResult | undefined : undefined,
  } : null;
}

export async function enrichComparables(actor: AuthUser, reportId: string, after?: string) {
  const { report } = await reportFor(actor, reportId);
  requireEditable(report);
  if (!firecrawlConfigured()) throw serviceUnavailable("Firecrawl is unavailable for comparable details.");
  const queued = await getOrm().transaction(async tx => {
    const current = await repo.lockReport(reportId, tx);
    if (!current) throw notFound("CMA not found.");
    requireEditable(current);
    const latest = await latestReportJob(JOB_ENRICH_COMPARABLES, reportId, tx);
    if (latest?.status === "queued" || latest?.status === "running") return false;
    await enqueue(JOB_ENRICH_COMPARABLES, { reportId, requestKey: randomString(24), after }, new Date(), tx);
    return true;
  });
  // The worker already polls the queue and cron can process the same job.
  if (queued) await wakeWorker("enrichComparables");
  return { status: "queued" as const };
}

export async function runComparableEnrichment(payload: Record<string, unknown>) {
  if (payload.result) return;
  const reportId = String(payload.reportId ?? "");
  const requestKey = String(payload.requestKey ?? "");
  const after = typeof payload.after === "string" ? payload.after : undefined;
  const report = await repo.findReport(reportId);
  if (!report || !EDITABLE.includes(report.status as ReportStatus)) return;
  const eligible = (await repo.listComps(reportId)).filter(c => {
    if (!c.selected || c.status !== "sold" || !c.soldDate || !c.soldPrice || !comparableListing(c)) return false;
    const saved = savedComparableDetails(report, c);
    return !saved || (c.listPrice == null && saved.listPrice != null) ||
      (c.originalListPrice == null && saved.originalListPrice != null) ||
      (c.listDate == null && saved.listDate != null) || (c.daysOnMarket == null && saved.daysOnMarket != null);
  });
  const candidates = eligible.filter(c => !after || c.id > after).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const batch = candidates.slice(0, 10);
  const signal = AbortSignal.timeout(25_000);
  const results = await Promise.allSettled(batch.map(c => savedComparableDetails(report, c) ?? fetchComparableDetails(c, signal)));
  const properties: EnrichmentProperty[] = batch.map((c, index) => {
    const fetched = results[index]!;
    return {
      id: c.id, address: c.address, source: c.source, changes: {},
      status: fetched.status === "rejected" ? "unreadable" : fetched.value ? "skipped" : "unverified",
    };
  });
  await getOrm().transaction(async tx => {
    const current = await repo.lockReport(reportId, tx);
    if (!current) return;
    let updated = 0;
    if (EDITABLE.includes(current.status as ReportStatus)) {
      const rows = await repo.listComps(reportId, tx);
      const currentRows = new Map(rows.map(c => [c.id, c]));
      const details = { ...current.content.comparableDetails };
      for (const [index, fetched] of results.entries()) {
        if (fetched.status !== "fulfilled" || !fetched.value) continue;
        const value = fetched.value;
        const comp = currentRows.get(batch[index]!.id);
        if (!comp?.selected || comp.status !== "sold" || comp.soldDate !== value.soldDate || comp.soldPrice !== value.soldPrice || comparableListing(comp)?.url !== value.url) continue;
        const saved = await repo.updateComp(comp.id, {
          listPrice: comp.listPrice ?? value.listPrice ?? null,
          originalListPrice: comp.originalListPrice ?? value.originalListPrice ?? null,
          listDate: comp.listDate ?? value.listDate ?? null,
          daysOnMarket: comp.daysOnMarket ?? value.daysOnMarket ?? null,
        }, tx);
        if (!saved) continue;
        const previous = savedComparableDetails(current, comp);
        const property = properties[index]!;
        property.status = "verified";
        if (comp.listPrice == null && saved.listPrice != null) property.changes.listPrice = saved.listPrice;
        if (comp.originalListPrice == null && saved.originalListPrice != null) property.changes.originalListPrice = saved.originalListPrice;
        if (comp.listDate == null && saved.listDate != null) property.changes.listDate = saved.listDate;
        if (comp.daysOnMarket == null && saved.daysOnMarket != null) property.changes.daysOnMarket = saved.daysOnMarket;
        const newFeatures = value.features.filter(feature => !previous?.features.includes(feature));
        if (newFeatures.length) property.changes.features = newFeatures.length;
        if (value.description && value.description !== previous?.description) property.changes.remarks = true;
        currentRows.set(comp.id, saved);
        details[comp.dedupeKey] = value;
        updated++;
      }
      if (updated) {
        const content = { ...current.content, comparableDetails: details };
        const comparableRows = [...currentRows.values()];
        const analysis = analyze(subjectForAnalysis(current.subject, content), engineComps(content, comparableRows), current.params, current.analysis?.settings);
        analysis.comparedToPublished = await compareToPublished(current, comparableRows, analysis, tx);
        await repo.updateReport(reportId, { content, analysis }, EDITABLE, tx);
      }
    }
    const result: EnrichmentResult = {
      attempted: batch.length, updated, remaining: Math.max(candidates.length - batch.length, 0),
      next: candidates.length > batch.length ? batch.at(-1)!.id : null,
      failed: results.filter(r => r.status === "rejected").length,
      properties,
    };
    await saveReportJobResult(JOB_ENRICH_COMPARABLES, requestKey, result, tx);
  });
}

export async function updateComparable(actor: AuthUser, reportId: string, compId: string, input: PatchCompInput) {
  const { report } = await reportFor(actor, reportId);
  requireEditable(report);
  const comp = await repo.findComp(report.id, compId);
  if (!comp) throw notFound("Comparable not found.");
  const patch: Parameters<typeof repo.updateComp>[1] = {};
  if (input.selected !== undefined) patch.selected = input.selected;
  if (input.notes !== undefined) patch.notes = input.notes;
  if (input.adjustments) {
    const prev = new Map(comp.adjustments.map(a => [a.id, a]));
    patch.adjustments = input.adjustments.map(a => {
      const old = a.id ? prev.get(a.id) : undefined;
      const same = old && old.amount === a.amount && old.reason === a.reason && old.category === a.category;
      return same ? old : { id: a.id && prev.has(a.id) ? a.id : randomString(10), category: a.category, amount: Math.round(a.amount), reason: a.reason, suggested: a.suggested, byEmail: actor.email, at: nowIso() };
    });
    await audit(report, actor, `Adjustments on ${comp.address}: ${patch.adjustments.map(a => `${a.category} ${a.amount >= 0 ? "+" : ""}${a.amount}`).join(", ") || "none"}`);
  }
  if (input.fields) {
    if (!comp.manual) throw conflict("Collected records can't be edited. Add a note or an adjustment instead, or deselect it.");
    const merged = { ...comp, ...input.fields } as unknown as RawComparable;
    const r = normalizeOne(merged, report.subject);
    if ("error" in r) throw badRequest(`This comparable can't be used: ${r.error}.`);
    Object.assign(patch, r.ok);
  }
  const row = await repo.updateComp(comp.id, patch);
  await touchDraft(report, actor);
  const updated = await recalc((await repo.findReport(report.id))!);
  return compView(row!, updated.analysis, isLease(report.content));
}

export async function removeComparable(actor: AuthUser, reportId: string, compId: string) {
  const { report } = await reportFor(actor, reportId);
  requireEditable(report);
  const comp = await repo.findComp(report.id, compId);
  if (!comp) throw notFound("Comparable not found.");
  if (!comp.manual) throw conflict("Collected comparables can't be deleted; deselect it to leave it out.");
  await repo.deleteComp(comp.id);
  await touchDraft(report, actor);
  await audit(report, actor, `Deleted comparable ${comp.address}`);
  await recalc((await repo.findReport(report.id))!);
  return { ok: true };
}

export async function setSelection(actor: AuthUser, reportId: string, selectedIds: string[]) {
  const { report } = await reportFor(actor, reportId);
  requireEditable(report);
  const known = new Set((await repo.listComps(report.id)).map(c => c.id));
  await repo.setSelection(report.id, selectedIds.filter(id => known.has(id)));
  await touchDraft(report, actor);
  await recalc((await repo.findReport(report.id))!);
  return get(actor, reportId);
}

export async function importCsv(actor: AuthUser, reportId: string, csv: string) {
  const { report } = await reportFor(actor, reportId);
  requireEditable(report);
  const { mapping, rows, truncated } = csvToRaw(csv);
  if (mapping.missingRequired.length) throw badRequest(`The CSV needs ${mapping.missingRequired.join(", ")}.`, { mapping: mapping.columns });
  const { comps, rejected, duplicates } = normalizeBatch(rows, report.subject);
  const inserted = await repo.insertComps(comps.map(c => manualRow(report.id, c, "csv")));
  const all = await repo.listComps(report.id);
  if (!engineComps(report.content, all).some(c => c.selected && c.status === "sold")) {
    const prelim = analyze(subjectForAnalysis(report.subject, report.content), engineComps(report.content, all), report.params, report.analysis?.settings);
    await repo.setSelection(report.id, [...autoSelect(prelim, engineComps(report.content, all))]);
  }
  await touchDraft(report, actor);
  await audit(report, actor, `Imported ${inserted.length} comparable(s) from CSV (${rejected.length} rejected, ${duplicates + comps.length - inserted.length} duplicates)`);
  await recalc((await repo.findReport(report.id))!);
  return {
    imported: inserted.length,
    duplicates: duplicates + (comps.length - inserted.length),
    rejected: rejected.slice(0, 50),
    rejectedCount: rejected.length,
    truncated,
    mapping: mapping.columns,
  };
}

export async function calculate(actor: AuthUser, reportId: string) {
  const { report } = await reportFor(actor, reportId);
  if (!EDITABLE.includes(report.status as ReportStatus)) throw conflict("Only a report under review can be recalculated.");
  await recalc(report);
  return get(actor, reportId);
}

// ---------- Publish / refresh / retry / cancel ----------

export async function publish(actor: AuthUser, reportId: string) {
  const { report, listing } = await reportFor(actor, reportId);
  if (report.status === "published") return { ...reportSummary(await withoutFixtureAnalysis(report)), alreadyPublished: true }; // idempotent
  requireEditable(report);
  // The seller reads these first; the report would otherwise say "Agent summary unavailable".
  const kind = reportTypeOf(report.content);
  const buyer = kind === "buyer";
  // Value history and the seller's report link are for seller listing reports only (not offer reviews or rent analyses).
  const sellerSide = kind === "seller";
  if (!report.content.executiveSummary?.trim()) throw conflict(`Write the executive summary (the note the ${buyer ? "buyer" : kind === "lease" ? "owner" : "seller"} reads first) before publishing.`);
  if (!report.content.pricingRecommendation?.trim()) throw conflict(buyer ? "Write the offer recommendation before publishing." : kind === "lease" ? "Write the rent recommendation before publishing." : "Write the pricing recommendation before publishing.");
  if (report.content.research && report.content.research.addressKey !== addressKey(listing.address)) throw conflict("The listing address changed. Start a new CMA before publishing.");
  const fresh = await recalc(report);
  if (fresh.analysis?.status !== "ok" && !fresh.override) throw conflict(fresh.analysis?.insufficientReason ?? "There isn't enough comparable data for a value. Add comparables or record an override with a reason.");
  const comps = await repo.listComps(report.id);
  if (comps.some(c => c.source === "browser:mred") && !providerById("browser:mred")?.redistributable) throw conflict("MRED listing data is available for agent review. Seller publication requires permission to redistribute those records.");
  if (config.isProduction && comps.some(c => c.selected && c.isFixture)) throw conflict("Development fixtures can't be published.");
  const now = new Date();
  const published = await repo.updateReport(
    report.id,
    { status: "published", publishedAt: now, publishedByEmail: actor.email, publishedByName: actor.name, reviewedByEmail: actor.email, reviewedByName: actor.name, stages: [...fresh.stages, { stage: "published", at: now.toISOString() }], pdfKey: null },
    EDITABLE,
  );
  if (!published) {
    const again = await repo.findReport(report.id);
    if (again?.status === "published") return { ...reportSummary(await withoutFixtureAnalysis(again)), alreadyPublished: true };
    throw conflict("This CMA changed while publishing. Reload and try again.");
  }
  await repo.supersedePublished(report.listingId, report.id, reportTypeOf(report.content));
  // Value snapshots feed the seller's history; a buyer offer review isn't part of it.
  if (sellerSide) await snapshot(published, comps);
  // The seller's private report link (/report/<token>) exists from the first published seller CMA on.
  if (sellerSide) await repo.ensureReportLink(report.listingId, randomString(REPORT_TOKEN_LENGTH), actor.email);
  if (config.storage.isConfigured) await queueReportExport(published, "pdf");
  await audit(published, actor, `Published version ${published.version} ${buyer ? "as a buyer offer review" : kind === "lease" ? "as a lease analysis" : "to the seller"} (${finalValue(published) ? `$${finalValue(published)!.toLocaleString("en-US")}` : "no value"})`, { listing: listing.address });
  return { ...reportSummary(published), alreadyPublished: false };
}

export async function snapshot(r: CmaReportRow, comps: CmaComparableRow[]) {
  const a = r.analysis;
  if (!a) return;
  await repo.insertSnapshot({
    listingId: r.listingId,
    reportId: r.id,
    estimatedValue: finalValue(r),
    soldCount: a.soldAll.count,
    activeCount: a.active.count,
    pendingCount: a.pending.count,
    medianSoldPrice: a.soldAll.medianPrice,
    medianPpsf: a.soldAll.medianPpsf,
    avgDom: a.soldAll.avgDom,
    soldKeys: comps.filter(c => c.status === "sold").map(c => c.dedupeKey),
  });
}

export async function revise(actor: AuthUser, reportId: string) {
  const { report, listing } = await reportFor(actor, reportId);
  if (report.status !== "published" && report.status !== "superseded") throw conflict("Start revisions from a published CMA.");
  const open = await repo.findOpenReport(report.listingId);
  if (open) {
    if (EDITABLE.includes(open.status as ReportStatus)) return { id: open.id, version: open.version, status: open.status };
    throw conflict("A CMA for this listing is already collecting. Open it when it is ready for review.");
  }
  if (addressKey(report.subject.address) !== addressKey(listing.address)) throw conflict("The listing address changed. Request a CMA for the new address.");
  const draft = await createVersion({
    listing, actor, status: "draft", provider: report.provider, params: report.params, subject: report.subject,
    trigger: "revision", basedOn: report, copyPublished: true, progressNote: "Draft copied from the published CMA",
  });
  await recalc({ ...draft, analysis: report.analysis });
  await audit(draft, actor, `Started an editable copy of published version ${report.version}`);
  return { id: draft.id, version: draft.version, status: draft.status };
}

/**
 * Refresh: from a published/superseded version → a new draft version with fresh data (content,
 * subject, search and the agent's own comparables carry over); from a draft → re-collect into it.
 */
export async function refresh(actor: AuthUser | null, reportId: string, opts: { listing?: ListingInfo; trigger?: "refresh" | "revision"; provider?: string; refreshPortals?: boolean } = {}) {
  const loaded = actor ? await reportFor(actor, reportId) : await (async () => {
    const report = await repo.findReport(reportId);
    const listing = report && (opts.listing ?? (await listingInfoById(report.listingId)));
    if (!report || !listing) throw notFound("CMA not found.");
    return { report, listing };
  })();
  const { report, listing } = loaded;
  // A CMA made with the test-only fixture source (now switched off) refreshes with manual entry instead, so the
  // website pages, county records and the agent's own comparables can still be collected.
  const own = providerById(report.provider);
  const fixtureOff = !opts.provider && !!own?.isFixture && !own.availability().available;
  const provider = providerById(fixtureOff ? "manual" : opts.provider ?? report.provider);
  if (!provider) throw badRequest("This CMA's data source no longer exists. Start a new request.");
  if (isLease(report.content) ? !LEASE_PROVIDERS.includes(provider.id) : provider.id === RENTALS) throw badRequest(isLease(report.content) ? "A lease CMA uses Rental listings or Manual entry as its data source." : "Rental listings are only for lease CMAs.");
  if (opts.provider && !provider.availability().available) throw conflict(provider.availability().reason ?? "The data source is unavailable.");
  if (["queued", "collecting", "normalizing", "analyzing"].includes(report.status)) throw conflict("This CMA is already collecting.");

  if (EDITABLE.includes(report.status as ReportStatus)) {
    if (!provider.availability().available) throw conflict(provider.availability().reason ?? "The data source isn't available.");
    const updated = await requeueCollect(report.id, provider.needsBrowser, EDITABLE, {
      provider: provider.id,
      params: { ...report.params, provider: provider.id },
      errorMessage: null,
      progressNote: "Waiting for the collector",
      stages: [...report.stages, { stage: "queued", at: nowIso(), note: "re-collect" }],
    }, provider.id === "manual" && !opts.provider, opts.refreshPortals === true);
    if (!updated) throw conflict("This CMA changed. Reload and try again.");
    if (actor) await audit(report, actor, `Re-collecting comparables with ${provider.label}`);
    return { id: report.id, version: report.version, status: "queued" as const };
  }

  if (report.status !== "published" && report.status !== "superseded" && report.status !== "failed" && report.status !== "cancelled") throw conflict("This CMA can't be refreshed right now.");
  const open = await repo.findOpenReport(report.listingId);
  if (open) throw conflict(`Version ${open.version} is already open. Continue that one.`);
  const collect = provider.availability().available;
  const sameAddress = addressKey(report.subject.address) === addressKey(listing.address);
  const next = await createVersion({
    listing,
    actor,
    status: collect ? "queued" : "ready_for_review",
    provider: provider.id,
    params: { ...report.params, provider: provider.id },
    subject: sameAddress ? report.subject : { address: listing.address, propertyType: "other", ...splitAddress(listing.address) },
    trigger: opts.trigger ?? (actor ? "revision" : "refresh"),
    basedOn: sameAddress ? report : undefined,
    progressNote: collect ? "Waiting for the collector" : "Copied from the last version",
  });
  // Carry over the agent's own comparables (and their adjustments and selection).
  const mine = sameAddress ? (await repo.listComps(report.id)).filter(c => c.manual) : [];
  await repo.insertComps(mine.map(({ id: _id, reportId: _r, createdAt: _c, updatedAt: _u, ...c }) => ({ ...c, reportId: next.id })));
  if (collect) await enqueueCollect(next.id, provider.needsBrowser, !!actor && provider.id === "manual" && !opts.provider, opts.refreshPortals === true);
  else await recalc(next);
  await audit(next, actor, `Started version ${next.version} from version ${report.version}${actor ? "" : " (weekly refresh)"}`);
  return { id: next.id, version: next.version, status: next.status };
}

export async function retry(actor: AuthUser, reportId: string) {
  const { report } = await reportFor(actor, reportId);
  if (report.status === "queued") return { id: report.id, version: report.version, status: report.status }; // idempotent
  if (report.status !== "failed") throw conflict("Only a failed CMA can be retried.");
  const provider = providerById(report.provider);
  if (!provider?.availability().available) throw conflict(provider?.availability().reason ?? "The data source isn't available. Start a new request with another source.");
  const open = await repo.findOpenReport(report.listingId);
  if (open) throw conflict(`Version ${open.version} is already open. Continue that one.`);
  const updated = await requeueCollect(report.id, provider.needsBrowser, ["failed"], {
    errorMessage: null,
    progressNote: "Waiting for the collector",
    stages: [...report.stages, { stage: "queued", at: nowIso(), note: "retry" }],
  })
    .catch(e => {
      if (isUniqueViolation(e)) throw conflict("Another CMA for this listing is open.");
      throw e;
    });
  if (!updated) throw conflict("This CMA changed. Reload and try again.");
  await audit(report, actor, "Retried collection");
  return { id: report.id, version: report.version, status: "queued" as const };
}

/** Admin approves (collection starts) or declines (cancelled, doesn't count) a CMA over the monthly limit. */
export async function decideApproval(actor: AuthUser, reportId: string, approve: boolean) {
  if (!can(actor, "cma.manage")) throw forbidden("Only admins can approve extra CMAs.");
  const report = await repo.findReport(reportId);
  if (!report) throw notFound("CMA not found.");
  if (report.status !== "approval") throw conflict("Nothing to approve.");
  const name = actor.name || "an admin";
  const address = report.subject.address;
  if (approve) {
    const updated = await requeueCollect(report.id, providerById(report.provider)?.needsBrowser ?? false, ["approval"], {
      progressNote: `Approved by ${name}. Waiting to resolve the listing address`,
      stages: [...report.stages, { stage: "queued", at: nowIso() }],
    });
    if (!updated) throw conflict("Nothing to approve.");
    await audit(report, actor, `Approved CMA version ${report.version} over the monthly limit`);
  } else {
    const updated = await repo.updateReport(report.id, {
      status: "cancelled", cancelledAt: new Date(), progressNote: `Declined by ${name}`,
      stages: [...report.stages, { stage: "cancelled", at: nowIso() }],
    }, ["approval"]);
    if (!updated) throw conflict("Nothing to approve.");
    await audit(report, actor, `Declined CMA version ${report.version} over the monthly limit`);
  }
  await notify(report.requestedByEmail, "cma", {
    title: approve ? `CMA approved: ${address}` : `CMA declined: ${address}`,
    body: approve ? "Collection has started." : `Declined by ${name}.`,
    url: `/listings/${report.listingId}/cma`,
  });
  return { ok: true };
}

/** Limits were turned off: every listing CMA still waiting starts collecting. Returns how many. */
export async function releaseWaiting(actor: AuthUser) {
  let released = 0;
  for (const r of await repo.listAwaitingApproval()) {
    const updated = await requeueCollect(r.id, providerById(r.provider)?.needsBrowser ?? false, ["approval"], {
      progressNote: `Limits turned off by ${actor.name || "an admin"}. Waiting to resolve the listing address`,
      stages: [...r.stages, { stage: "queued", at: nowIso() }],
    });
    if (updated) {
      released++;
      await audit(r, actor, `Monthly limits turned off: CMA version ${r.version} started`);
    }
  }
  return released;
}

export async function cancel(actor: AuthUser, reportId: string) {
  const { report } = await reportFor(actor, reportId);
  if (report.status === "cancelled") return { id: report.id, status: report.status }; // idempotent
  const cancellable: ReportStatus[] = ["approval", "queued", "collecting", "normalizing", "analyzing", "ready_for_review", "draft"];
  if (!cancellable.includes(report.status as ReportStatus)) throw conflict("Published or finished versions can't be cancelled.");
  const updated = await repo.updateReport(report.id, { status: "cancelled", cancelledAt: new Date(), progressNote: "Cancelled", stages: [...report.stages, { stage: "cancelled", at: nowIso() }] }, cancellable);
  if (!updated) throw conflict("This CMA changed. Reload and try again.");
  await audit(report, actor, `Cancelled version ${report.version}`);
  return { id: report.id, status: "cancelled" as const };
}

// ---------- History, preview, PDF, context ----------

export async function history(actor: AuthUser, listingId: string, limit: number, offset: number) {
  await listingFor(actor, listingId);
  const reports = await repo.listReports(listingId);
  const snaps = await repo.listSnapshots(listingId);
  const items = await Promise.all(reports.slice(offset, offset + limit).map(withoutFixtureAnalysis));
  const legacyIds = new Set(reports.filter(r => hasFixtureAnalysis(r) || (!config.cmaBuilder.devFixtures && providerById(r.provider)?.isFixture)).map(r => r.id));
  return {
    total: reports.length,
    items: items.map(r => ({ ...reportSummary(r), changePct: r.analysis?.comparedToPublished?.changePct ?? null, newSales: r.analysis?.comparedToPublished?.newSales ?? null })),
    trend: snaps
      .filter(s => s.estimatedValue != null && (s.reportId === null || !legacyIds.has(s.reportId)))
      .reverse()
      .map(s => ({ at: s.createdAt, estimatedValue: s.estimatedValue, medianSoldPrice: s.medianSoldPrice, medianPpsf: s.medianPpsf, soldCount: s.soldCount, activeCount: s.activeCount })),
  };
}

/** The version the builder opens: the unfinished one, else the published one, else the latest. */
export async function current(actor: AuthUser, listingId: string) {
  const s = await status(actor, listingId);
  const open = s.current && OPEN_STATUSES.includes(s.current.status as ReportStatus) ? s.current : null;
  const id = open?.id ?? s.published?.id ?? s.current?.id;
  return { ...s, report: id ? await get(actor, id) : null };
}

export async function previewHtml(actor: AuthUser, reportId: string, audience: "agent" | "seller" = "agent", embedded = false): Promise<string> {
  const { report, listing } = await reportFor(actor, reportId);
  const comps = await repo.listComps(report.id);
  const showPhotos = audience === "agent" || report.content.showPortalPhotos !== false;
  const [images, agent] = await Promise.all([
    showPhotos ? loadReportImages(report, audience === "agent" || canShareComparablePhotos(report) ? comps : [], embedded ? 3000 : undefined) : {},
    loadReportAgent(listing.agentEmail),
  ]);
  return renderReportHtml({ report: consistent(report, comps), comps, listing, audience, preview: report.status !== "published" && report.status !== "superseded", images, agent });
}

export async function pdf(actor: AuthUser, reportId: string, format: ReportFormat = "pdf", download = false) {
  const { report } = await reportFor(actor, reportId);
  return exportLink(report, format, download);
}

async function queueReportExport(report: CmaReportRow, format: ReportFormat) {
  const exportKey = `${reportExportKey(report)}.${format}`;
  const queued = await enqueueUnique(JOB_RENDER_PDF, { reportId: report.id, exportKey, format }, "exportKey");
  if (queued) await wakeWorker("renderPdf");
  return queued;
}

const inlineExports = new Map<string, Promise<void>>();

async function exportLink(report: CmaReportRow, format: ReportFormat, download: boolean) {
  const published = report.status === "published" || report.status === "superseded";
  if (!published && !EDITABLE.includes(report.status as ReportStatus)) throw conflict("This CMA is not ready to export.");
  const label = format === "pdf" ? "PDF" : "PowerPoint";
  if (!config.storage.isConfigured) {
    try {
      const { renderReportDownload } = await import("./cma-builder.jobs.js");
      return { status: "file" as const, file: await renderReportDownload(report, format), version: report.version };
    } catch (e) {
      logger.error("CMA direct export failed", { reportId: report.id, format, error: String(e) });
      throw serviceUnavailable(`Could not generate the ${label}. Please try again shortly.`);
    }
  }

  const fileKey = `${reportExportKey(report)}.${format}`;
  const ready = async () => ({
    status: "ready" as const,
    url: await signedDownloadUrl(fileKey, 600, download ? `CMA-v${report.version}.${format}` : undefined),
    version: report.version,
  });
  const pending = { status: "rendering" as const, url: null, version: report.version };
  if (await reportObjectExists(fileKey)) return ready();

  if (config.cmaBuilder.exportInline) {
    if (inlineExports.has(fileKey)) return pending;
    const render = (async () => {
      const { runRenderPdf } = await import("./cma-builder.jobs.js");
      await runRenderPdf({ reportId: report.id, exportKey: fileKey, format });
    })();
    inlineExports.set(fileKey, render);
    try {
      await render;
    } catch (e) {
      logger.error("CMA export failed", { reportId: report.id, format, error: String(e) });
      await queueReportExport(report, format);
      throw serviceUnavailable(`Could not generate the ${label}. Try again shortly.`);
    } finally {
      inlineExports.delete(fileKey);
    }
    if (await reportObjectExists(fileKey)) return ready();
    throw conflict("This CMA changed while the file was being prepared. Download the current version again.");
  }

  const job = await latestExportJob(JOB_RENDER_PDF, fileKey);
  const now = Date.now();
  if (job?.status === "queued" && job.lastError && job.runAt.getTime() > now) {
    throw serviceUnavailable(`${label} generation failed. The worker will retry automatically.`);
  }
  if (job?.status === "failed" && now - job.updatedAt.getTime() < 60_000) {
    throw serviceUnavailable(`${label} generation failed. Try downloading again in a minute.`);
  }
  if (job?.status === "queued" || job?.status === "running") {
    if (now - job.updatedAt.getTime() >= 3 * 60_000) {
      throw serviceUnavailable("The report worker is taking too long. Try again shortly.");
    }
  } else {
    await queueReportExport(report, format);
  }
  return pending;
}

/** Marketing numbers next to the CMA (showings, feedback, views). Never used in the valuation. */
export async function context(actor: AuthUser, listingId: string) {
  await listingFor(actor, listingId);
  return {
    activity: await marketingActivity(listingId),
    connectors: [
      { id: "ga4", label: "Google Analytics 4", connected: false, note: "Not connected on the new backend yet." },
      { id: "google_ads", label: "Google Ads", connected: false, note: "Not connected on the new backend yet." },
      { id: "meta_ads", label: "Meta Ads", connected: false, note: "Not connected on the new backend yet." },
      { id: "lofty", label: "Lofty leads", connected: false, note: "The Lofty connection isn't on the new backend yet." },
      { id: "open_house", label: "Open house sign-ins", connected: true, note: "Counts submitted through the listing’s open-house sign-in form." },
    ],
    note: "Marketing engagement is shown for context only. It does not change the calculated market value.",
  };
}

// ---------- Seller side (token link, public) ----------

export async function sellerCma(token: string) {
  const listingId = await listingIdForToken(token);
  if (!listingId) throw notFound("This link has expired. Ask your agent for a new one.");
  // The seller sees seller listing reports only; buyer offer reviews stay with the agent.
  const reports = (await repo.listReports(listingId)).filter(r => reportTypeOf(r.content) === "seller");
  const state = sellerState(reports);
  const pub = reports.find(r => r.status === "published");
  const published = await Promise.all(reports
    .filter(r => r.status === "published" || r.status === "superseded")
    .map(withoutFixtureAnalysis));
  const history = published
    .filter(r => (r.status === "published" || r.status === "superseded") && r.publishedAt && finalValue(r))
    .sort((a, b) => a.publishedAt!.getTime() - b.publishedAt!.getTime())
    .map(r => ({ version: r.version, publishedAt: r.publishedAt, estimatedValue: finalValue(r), range: recommendedRange(r), askingPrice: r.askingPriceCents == null ? null : Math.round(r.askingPriceCents / 100) }));
  if (!pub) return { state, report: null, history };
  const provider = providerById(pub.provider);
  const comps = await repo.listComps(pub.id);
  return { state, report: sellerReport(consistent(pub, comps), comps, provider?.redistributable ?? false), history };
}

async function publishedForToken(token: string) {
  const listingId = await listingIdForToken(token);
  const pub = listingId ? await repo.latestPublished(listingId) : undefined;
  if (!listingId || !pub) throw notFound("There is no published market analysis yet.");
  const listing = (await listingInfoById(listingId))!;
  return { pub, listing };
}

export async function sellerReportHtml(token: string): Promise<string> {
  const { pub, listing } = await publishedForToken(token);
  const comps = await repo.listComps(pub.id);
  const [images, agent] = await Promise.all([
    pub.content.showPortalPhotos !== false ? loadReportImages(pub, canShareComparablePhotos(pub) ? comps : []) : {},
    loadReportAgent(listing.agentEmail),
  ]);
  return renderReportHtml({ report: consistent(pub, comps), comps, listing, audience: "seller", images, agent });
}

export async function sellerPdf(token: string, format: ReportFormat = "pdf", download = false) {
  const { pub } = await publishedForToken(token);
  return exportLink(pub, format, download);
}

// ---------- Sharing: view-only access for other agents ----------
// The listing's agent (or staff) picks agents from the team; each gets an email and sees the CMA under
// My requests › Shared with me. Viewers see the report (seller version), the value and the comparable
// sales. They can't change anything, and never see the seller's contact details, notes or the build log.

const lower = (s: string) => s.trim().toLowerCase();

/** Team members who can be given access: active, signed-in staff and agents (not guests). */
async function shareCandidates() {
  return (await listUsers({ status: "active" })).filter(u => u.role !== "guest").map(u => ({ email: lower(u.email), name: u.name }));
}

export async function shares(actor: AuthUser, listingId: string) {
  const l = await listingFor(actor, listingId);
  const [rows, people] = await Promise.all([repo.listShares(listingId), shareCandidates()]);
  const taken = new Set([lower(l.agentEmail), ...rows.map(r => r.email)]);
  return {
    viewers: rows.map(r => ({ email: r.email, name: r.name, sharedByName: r.sharedByName, at: r.createdAt })),
    options: people.filter(p => !taken.has(p.email)).sort((a, b) => a.name.localeCompare(b.name)),
    max: repo.SHARE_MAX,
  };
}

/** Shares with several agents at once. Unknown people, the listing's own agent and repeats are skipped. */
export async function share(actor: AuthUser, listingId: string, emails: string[]) {
  const l = await listingFor(actor, listingId);
  const people = new Map((await shareCandidates()).map(p => [p.email, p]));
  const existing = await repo.listShares(listingId);
  let count = existing.length;
  const added: string[] = [];
  const skipped: string[] = [];
  const reports = await repo.listReports(listingId);
  const ready = reports.some(r => r.status === "published" || r.status === "superseded" || EDITABLE.includes(r.status as ReportStatus));
  for (const raw of [...new Set(emails.map(lower))]) {
    const person = people.get(raw);
    if (!person || person.email === lower(l.agentEmail)) { skipped.push(raw); continue; }
    if (count >= repo.SHARE_MAX) throw badRequest(`A CMA can be shared with up to ${repo.SHARE_MAX} agents.`);
    const isNew = await repo.insertShare({ listingId, email: person.email, name: person.name, sharedByEmail: lower(actor.email), sharedByName: actor.name });
    if (!isNew) continue;
    count++;
    added.push(person.name);
    // The share stands even if the email can't be sent.
    await mailCmaShared({ to: person.email, listingId, address: l.address, byName: actor.name, ready }).catch(e => logger.warn("CMA share email failed", { listingId, error: String(e) }));
  }
  if (added.length) await repo.insertLog({ reportId: reports[0]?.id ?? null, listingId, kind: "audit", level: "info", message: `Shared the CMA (view only) with ${added.join(", ")}`, actorEmail: actor.email });
  return { added, skipped };
}

export async function unshare(actor: AuthUser, listingId: string, email: string) {
  await listingFor(actor, listingId);
  const removed = await repo.deleteShare(listingId, email);
  if (removed) await repo.insertLog({ reportId: null, listingId, kind: "audit", level: "info", message: `Stopped sharing the CMA with ${lower(email)}`, actorEmail: actor.email });
  return { removed };
}

/** What a viewer sees: the published version, else the newest one under review, else the one being built. */
function viewerReport(reports: CmaReportRow[]) {
  return reports.find(r => r.status === "published")
    ?? reports.find(r => EDITABLE.includes(r.status as ReportStatus))
    ?? reports.find(r => OPEN_STATUSES.includes(r.status as ReportStatus))
    ?? reports.find(r => r.status === "superseded");
}
const viewable = (r?: CmaReportRow) => !!r && (r.status === "published" || r.status === "superseded" || EDITABLE.includes(r.status as ReportStatus));

async function sharedListing(actor: AuthUser, listingId: string) {
  const s = await repo.findShare(listingId, actor.email);
  if (!s) throw notFound("This CMA isn't shared with you.");
  const listing = await listingInfoById(listingId);
  if (!listing) throw notFound("This CMA isn't shared with you.");
  return { s, listing };
}

/** "Shared with me" on My requests. */
export async function sharedWithMe(actor: AuthUser) {
  const rows = await repo.sharesFor(actor.email);
  return Promise.all(rows.map(async ({ share: s, address, agentName }) => {
    const r = viewerReport(await repo.listReports(s.listingId));
    return {
      listingId: s.listingId,
      address: formatFreeAddress(address),
      agentName,
      sharedByName: s.sharedByName,
      sharedAt: s.createdAt,
      status: r?.status ?? null,
      version: r?.version ?? null,
      ready: viewable(r),
      estimatedValue: r && viewable(r) ? finalValue(r) : null,
    };
  }));
}

export async function sharedView(actor: AuthUser, listingId: string) {
  const { s, listing } = await sharedListing(actor, listingId);
  const found = viewerReport(await repo.listReports(listingId));
  const base = { listingId, address: listing.address, agentName: listing.agentName, sharedByName: s.sharedByName, sharedAt: s.createdAt };
  if (!found || !viewable(found)) return { ...base, report: null, status: found?.status ?? null };
  const comps = await repo.listComps(found.id);
  const r = await withoutFixtureAnalysis(consistent(found, comps));
  return {
    ...base,
    status: r.status,
    report: {
      id: r.id,
      version: r.version,
      status: r.status,
      draft: r.status !== "published" && r.status !== "superseded",
      publishedAt: r.publishedAt,
      reportType: reportTypeOf(r.content),
      estimatedValue: finalValue(r),
      range: recommendedRange(r),
      recommendedListPrice: r.content.recommendedListPrice ?? null,
      askingPrice: r.askingPriceCents == null ? null : Math.round(r.askingPriceCents / 100),
      soldCount: r.analysis?.sold.count ?? 0,
      subject: { address: r.subject.address, propertyType: r.subject.propertyType, beds: r.subject.beds, baths: r.subject.baths, sqft: r.subject.sqft, yearBuilt: r.subject.yearBuilt },
      comparables: comps.filter(c => c.selected).map(c => ({
        id: c.id, address: c.address, status: c.status, soldPrice: c.soldPrice, soldDate: c.soldDate, listPrice: c.listPrice,
        beds: c.beds, baths: c.baths, sqft: c.sqft, distanceMi: c.distanceMi, daysOnMarket: c.daysOnMarket,
      })),
    },
  };
}

async function sharedReport(actor: AuthUser, listingId: string) {
  const { listing } = await sharedListing(actor, listingId);
  const r = viewerReport(await repo.listReports(listingId));
  if (!r || !viewable(r)) throw conflict("This CMA is still being built. Open it again once it's ready for review.");
  return { report: r, listing };
}

/** The report as the seller would see it (no agent notes, overrides or contact details). */
export async function sharedHtml(actor: AuthUser, listingId: string, embedded = false) {
  const { report, listing } = await sharedReport(actor, listingId);
  const comps = await repo.listComps(report.id);
  const [images, agent] = await Promise.all([
    report.content.showPortalPhotos !== false ? loadReportImages(report, canShareComparablePhotos(report) ? comps : [], embedded ? 3000 : undefined) : {},
    loadReportAgent(listing.agentEmail),
  ]);
  return renderReportHtml({ report: consistent(report, comps), comps, listing, audience: "seller", preview: report.status !== "published" && report.status !== "superseded", images, agent });
}

export async function sharedPdf(actor: AuthUser, listingId: string, format: ReportFormat = "pdf", download = false) {
  const { report } = await sharedReport(actor, listingId);
  return exportLink(report, format, download);
}

// ---------- The seller's private report link (/report/<token>) ----------
// One link per listing, made when a seller CMA is first published. It always shows the latest published
// seller report (buyer offer reviews never), with the PDF and print. Opens are counted for the agent.

const REPORT_TOKEN_LENGTH = 24;

function reportLinkView(l: Awaited<ReturnType<typeof repo.findReportLink>>) {
  return l ? { token: l.token, path: `/report/${l.token}`, url: `${config.appUrl.replace(/\/+$/, "")}/report/${l.token}`, opens: l.opens, firstOpenedAt: l.firstOpenedAt, lastOpenedAt: l.lastOpenedAt, createdAt: l.createdAt } : null;
}

/** The agent's view of the link (null until a seller CMA is published). */
export async function reportLink(actor: AuthUser, listingId: string) {
  await listingFor(actor, listingId);
  const [link, pub] = await Promise.all([repo.findReportLink(listingId), repo.latestPublished(listingId)]);
  return { link: reportLinkView(link), published: !!pub };
}

/** Makes the link for a listing that already has a published seller CMA (older ones, before links existed). */
export async function createReportLink(actor: AuthUser, listingId: string) {
  await listingFor(actor, listingId);
  if (!(await repo.latestPublished(listingId))) throw conflict("Publish the seller CMA first. The link shows the published report.");
  return { link: reportLinkView(await repo.ensureReportLink(listingId, randomString(REPORT_TOKEN_LENGTH), actor.email)), published: true };
}

async function reportForLink(token: string) {
  const t = token.trim();
  const link = t.length >= 20 && t.length <= 64 ? await repo.findReportLinkByToken(t) : undefined;
  const pub = link ? await repo.latestPublished(link.listingId) : undefined;
  if (!link || !pub) throw notFound("This report link isn't active. Ask your agent for a new one.");
  const listing = (await listingInfoById(link.listingId))!;
  return { link, pub, listing };
}

/** Public page data: what the seller sees above the report. */
export async function publicReport(token: string) {
  const { pub, listing } = await reportForLink(token);
  const [row, agent] = await Promise.all([listingRepo.findListingById(listing.id), findReportAgentCard(listing.agentEmail)]);
  const r = await withoutFixtureAnalysis(pub);
  const [street = listing.address, ...rest] = listing.address.split(",");
  return {
    sellerFirst: row?.sellerName?.trim().split(/\s+/)[0] ?? "",
    street: street.trim(),
    cityLine: rest.join(",").trim(),
    publishedAt: r.publishedAt,
    version: r.version,
    estimatedValue: finalValue(r),
    range: recommendedRange(r),
    recommendedListPrice: r.content.recommendedListPrice ?? null,
    soldCount: r.analysis?.sold.count ?? 0,
    agent: { name: agent?.name || listing.agentName, title: agent?.title ?? null, phone: agent?.phone ?? null, email: listing.agentEmail },
  };
}

async function findReportAgentCard(email: string) {
  // Name, title and phone only (no headshot download); the report itself carries the portrait.
  const a = await findReportAgentProfile(email).catch(() => null);
  return a ? { name: a.name, title: a.title, phone: a.phone } : null;
}

export async function publicReportHtml(token: string): Promise<string> {
  const { pub, listing } = await reportForLink(token);
  const comps = await repo.listComps(pub.id);
  const [images, agent] = await Promise.all([
    pub.content.showPortalPhotos !== false ? loadReportImages(pub, canShareComparablePhotos(pub) ? comps : []) : {},
    loadReportAgent(listing.agentEmail),
  ]);
  return renderReportHtml({ report: consistent(pub, comps), comps, listing, audience: "seller", images, agent });
}

export async function publicReportPdf(token: string, format: ReportFormat = "pdf", download = false) {
  const { pub } = await reportForLink(token);
  return exportLink(pub, format, download);
}

/** The page was opened (the page calls this once per visit; agent previews don't). */
export async function reportOpened(token: string) {
  const { link } = await reportForLink(token);
  await repo.countReportOpen(link.token);
  return { ok: true };
}
