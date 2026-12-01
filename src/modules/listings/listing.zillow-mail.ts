// Zillow views/saves without typing: agents forward Zillow's "Your Daily Listing Report" emails to the reports
// mailbox (team@ in production), the Hub reads it over IMAP twice a day, stores one row per address per day and
// sums them into each listing's weekly numbers (marked automatic). Nothing here touches Zillow's website.
// Ported from convex/zillow.ts (scan / ingest / rollupZillow / forListing / forwardingCode).
import { config } from "../../config/index.js";
import { addressKey, weekOf } from "../../shared/launch-steps.js";
import { readReportsMailbox } from "../../integrations/email/reports-mailbox.js";
import { parseForwardingConfirmation, parseZillowDaily } from "../../shared/zillow-report-parse.js";
import type { AuthUser } from "../../types/auth.js";
import { logger } from "../../utils/logger.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import type { ListingRow } from "./listing.model.js";
import * as repo from "./listing.repository.js";

/** Same as ZILLOW_ESTIMATE in listing.zillow.ts (not imported: that module pulls in the browser code). */
const ESTIMATE = "zillow-estimate";

export const JOB_ZILLOW_ROLLUP = "zillow.rollupListing";
const SCAN_KEY = "zillow:lastScan";
type ScanStatus = { at: number; tally: Record<string, number>; errors: string[] };

const dayMs = (day: string) => Date.parse(`${day}T12:00:00Z`);

/** Twice-daily task: read new Zillow report emails and fill the matching listings' numbers. */
export async function scanZillowReports(opts: { days?: number; max?: number } = {}) {
  const tally: Record<string, number> = { seen: 0, skipped: 0, known: 0, matched: 0, unmatched: 0, dup: 0 };
  const errors: string[] = [];
  if (!config.reportsMailbox.isConfigured) {
    logger.info("Zillow report scan skipped: reports mailbox is not configured");
    return { skipped: true, tally, errors };
  }
  try {
    const { seen, known, messages } = await readReportsMailbox({
      gmail: 'subject:"Daily Listing Report"', subjects: ["Daily Listing Report"], sinceDays: opts.days ?? 4, max: opts.max ?? 60,
      prefer: "html", known: ids => repo.knownZillowExternalIds(ids),
    });
    tally.seen = seen;
    tally.known = known;
    for (const m of messages) {
      const p = parseZillowDaily(m.subject, m.text, m.date);
      if (!p || !p.day) {
        tally.skipped = (tally.skipped ?? 0) + 1;
        continue;
      }
      const status = await ingestReport({ externalId: m.id, ...p });
      tally[status] = (tally[status] ?? 0) + 1;
    }
  } catch (e) {
    errors.push(String(e instanceof Error ? e.message : e).slice(0, 300));
  }
  const status: ScanStatus = { at: Date.now(), tally, errors };
  await setSetting(SCAN_KEY, status, "system");
  logger.info("Zillow report scan", status);
  if (errors.length) throw new Error(errors.join(" | "));
  return status;
}

/** Save one day's numbers, then re-add up the week for every listing at that address. */
export async function ingestReport(a: { externalId: string; address: string; day: string; views: number; saves: number }) {
  const key = addressKey(a.address);
  const changed = await repo.upsertZillowReport({ ...a, addressKey: key });
  if (!changed) return "dup";
  const listings = await repo.listingsByAddressKey(key);
  for (const l of listings) await rollupZillow(l);
  return listings.length ? "matched" : "unmatched";
}

/** Sum a listing's daily reports into weekly listing_metrics rows (zillowViews/zillowSaves/zillowDays, automatic). */
export async function rollupZillow(l: ListingRow) {
  const start = new Date((l.liveDate ? dayMs(l.liveDate) : l.createdAt.getTime()) - 21 * 864e5).toISOString().slice(0, 10);
  const reports = await repo.zillowReportsSince(l.addressKey, start);
  const weeks = new Map<string, { views: number; saves: number; days: number }>();
  for (const r of reports) {
    const wk = weekOf(dayMs(r.day));
    const w = weeks.get(wk) ?? { views: 0, saves: 0, days: 0 };
    w.views += r.views;
    w.saves += r.saves;
    w.days++;
    weeks.set(wk, w);
  }
  for (const [wk, w] of weeks) {
    const cur = await repo.findMetric(l.id, wk);
    if (cur && cur.zillowViews === w.views && cur.zillowSaves === w.saves && cur.zillowDays === w.days && cur.auto.includes("zillow") && !cur.auto.includes(ESTIMATE)) continue;
    const { id: _id, listingId: _l, weekOf: _w, createdAt: _c, updatedAt: _u, ...rest } = cur ?? ({} as Partial<NonNullable<typeof cur>>);
    await repo.upsertMetric(l.id, wk, {
      ...rest,
      zillowViews: w.views, zillowSaves: w.saves, zillowDays: w.days,
      auto: [...new Set([...(cur?.auto ?? []), "zillow"])].filter(x => x !== ESTIMATE), // report numbers are exact
      enteredByEmail: cur?.enteredByEmail ?? "auto",
    });
  }
  if (weeks.size) await repo.touchListing(l.id);
  return weeks.size;
}

/** Job "zillow.rollupListing": a listing was created or its address/live date changed. */
export async function rollupListing(listingId: string) {
  const l = await repo.findListingById(listingId);
  return l ? rollupZillow(l) : 0;
}

/** The listing page's "Filled in automatically" block: recent days + scan health + where to forward. */
export async function zillowReportsFor(l: ListingRow) {
  const recent = await repo.recentZillowReports(l.addressKey, 14);
  const last = await getSetting<ScanStatus | null>(SCAN_KEY, null);
  return {
    days: recent.map(r => ({ day: r.day, views: r.views, saves: r.saves })),
    lastScanAt: last?.at ?? null,
    scanOk: last ? last.errors.length === 0 : null,
    forwardTo: config.reportsMailbox.user ?? null,
    page: l.zillowPage?.views != null ? { url: l.zillowPage.url, views: l.zillowPage.views, saves: l.zillowPage.saves ?? 0, checkedAt: l.zillowPage.checkedAt } : null,
    reel: l.reelAuto ?? null,
  };
}

/** Gmail sends a confirmation code to the reports mailbox when an agent adds it as a forwarding address. */
export async function forwardingCode(_actor: AuthUser, email: string) {
  const want = email.trim().toLowerCase();
  const { messages } = await readReportsMailbox({
    gmail: 'subject:"Gmail Forwarding Confirmation"', subjects: ["Gmail Forwarding Confirmation"], sinceDays: 2, max: 25,
    prefer: "text", known: async () => new Set(),
  });
  for (const m of messages.sort((a, b) => b.date - a.date)) {
    const p = parseForwardingConfirmation(m.subject);
    if (p && p.from === want) return { code: p.code, from: p.from, at: new Date(m.date).toISOString() };
  }
  return null;
}
