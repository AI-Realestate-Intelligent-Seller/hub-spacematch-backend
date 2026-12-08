// Automatic numbers for the listing ad cards (was convex/listingAds.ts refreshWeb/refreshAllWeb and convex/paidAds.ts):
//   - website card: Google Analytics page views / visitors / inquiries for the listing's pages
//   - Instagram/Facebook + Google cards: Meta Ads / Google Ads campaigns whose name has the listing's street
//     ("SM | 2147 W Thomas | Meta | Launch") or matches the campaign name/ID the agent typed on the card.
// Read-only, plain code, no AI. Each feed is skipped until its keys are set (see config.ads).
import { inArray } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import type { Campaign } from "../../integrations/ads/campaign.js";
import { gaConfigured, gaReport } from "../../integrations/ads/ga4.client.js";
import { googleAdsConfigured, googleCampaigns } from "../../integrations/ads/google-ads.client.js";
import { metaCampaigns, metaConfigured } from "../../integrations/ads/meta-ads.client.js";
import { streetRegex } from "../../integrations/youtube/youtube.client.js";
import { logger } from "../../utils/logger.js";
import { listings } from "../listings/listing.model.js";
import { setSetting } from "../settings/setting.service.js";
import { matchInfo } from "./listing-ad.service.js";
import * as repo from "./listing-ad.repository.js";

const WEB_LIVE = ["Coming soon", "Active", "Under contract"];
const ADS_LIVE = ["Preparing", "Coming soon", "Active", "Under contract"];
type WebPage = { host: string; path: string; views: number };

const liveListings = (statuses: string[]) => getOrm()
  .select({ id: listings.id, address: listings.address, mlsNumber: listings.mlsNumber, links: listings.links, liveDate: listings.liveDate, createdAt: listings.createdAt })
  .from(listings).where(inArray(listings.status, statuses));

// ---------- Google Analytics (website card) ----------

const pathFilter = (patterns: string[]) => ({
  orGroup: { expressions: patterns.map(p => ({ filter: { fieldName: "pagePath", stringFilter: { matchType: "PARTIAL_REGEXP", value: p, caseSensitive: false } } })) },
});

export async function fetchWeb(patterns: string[], startDate: string) {
  const range = { startDate, endDate: "today" };
  // 1) Deduplicated visitors + page views across every matching page.
  const totals = await gaReport({ ...range, metrics: ["totalUsers", "screenPageViews"], dimensionFilter: pathFilter(patterns) });
  // 2) Per page views + inquiries (Lofty fires generate_lead / contact_click).
  const events = await gaReport({
    ...range,
    metrics: ["eventCount"],
    dimensions: ["hostName", "pagePath", "eventName"],
    dimensionFilter: { andGroup: { expressions: [
      pathFilter(patterns),
      { filter: { fieldName: "eventName", inListFilter: { values: ["page_view", "generate_lead", "contact_click"] } } },
    ] } },
  });
  const t = totals[0]?.metricValues ?? [];
  const pages = new Map<string, WebPage>();
  let leads = 0;
  let clicks = 0;
  for (const r of events) {
    const [host = "", path = "", ev] = (r.dimensionValues ?? []).map(d => d.value);
    const n = Number(r.metricValues?.[0]?.value ?? 0);
    if (ev === "generate_lead") leads += n;
    else if (ev === "contact_click") clicks += n;
    else {
      const k = `${host}${path}`;
      const p = pages.get(k) ?? { host: host.replace(/^www\./, ""), path, views: 0 };
      p.views += n;
      pages.set(k, p);
    }
  }
  return { reach: Number(t[0]?.value ?? 0), views: Number(t[1]?.value ?? 0), leads, clicks, pages: [...pages.values()].sort((a, b) => b.views - a.views).slice(0, 6) };
}

async function refreshWeb(l: Awaited<ReturnType<typeof liveListings>>[number]) {
  const { patterns } = matchInfo({ address: l.address, mlsNumber: l.mlsNumber, links: l.links });
  if (!patterns.length) return "no-match-info";
  // From the MLS live date; without one, the 60 days before it was added to the Hub.
  const startDate = l.liveDate ?? new Date(l.createdAt.getTime() - 60 * 864e5).toISOString().slice(0, 10);
  const cur = await repo.findAd(l.id, "website");
  try {
    const d = await fetchWeb(patterns, startDate);
    await repo.upsertAd(l.id, "website", {
      status: d.views > 0 ? "running" : "not_started", source: "ga", startDate,
      reach: d.reach, views: d.views, clicks: d.clicks, leads: d.leads, pages: JSON.stringify(d.pages),
      error: null, requestedAt: null, updatedByEmail: "auto",
    });
    return "ok";
  } catch (e) {
    // Keep the last good numbers; show the error on the card.
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    await repo.upsertAd(l.id, "website", cur ? { status: cur.status, source: "ga", error, requestedAt: null } : { status: "not_started", source: "ga", error });
    return "error";
  }
}

/** Twice daily: Google Analytics numbers for every live listing's web pages. */
export async function refreshAllWeb() {
  if (!gaConfigured()) return { skipped: "Google Analytics isn't connected (GA_SERVICE_ACCOUNT / GA_PRIVATE_KEY)." };
  const rows = await liveListings(WEB_LIVE);
  const out: Record<string, number> = { listings: rows.length };
  for (const l of rows) {
    const status = await refreshWeb(l);
    out[status] = (out[status] ?? 0) + 1;
  }
  logger.info("Listing web refresh", out);
  return out;
}

// ---------- Meta Ads + Google Ads (Instagram/Facebook + Google cards) ----------

/** Campaigns for one listing: the agent's campaign name/ID wins, else the street in the name. */
export function matchCampaigns(address: string, ref: string | null | undefined, all: Campaign[]): Campaign[] {
  const r = (ref ?? "").trim().toLowerCase();
  if (r) return all.filter(c => c.id === r || c.name.toLowerCase().includes(r));
  const re = streetRegex(address);
  return re ? all.filter(c => re.test(c.name)) : [];
}

export function combine(cs: Campaign[]) {
  const rank = ["running", "scheduled", "paused", "ended"];
  const status = rank.find(s => cs.some(c => c.status === s)) ?? "paused";
  const starts = cs.map(c => c.start).filter(Boolean).sort() as string[];
  const ends = cs.map(c => c.end).filter(Boolean).sort() as string[];
  const sum = (k: "reach" | "clicks" | "leads" | "spend") => cs.reduce((a, c) => a + c[k], 0);
  return {
    status, startDate: starts[0] ?? null, endDate: cs.every(c => c.end) ? (ends[ends.length - 1] ?? null) : null,
    reach: sum("reach"), clicks: sum("clicks"), leads: sum("leads"), spend: Math.round(sum("spend") * 100) / 100,
    campaigns: JSON.stringify(cs.map(c => ({ id: c.id, name: c.name, status: c.status }))),
  };
}

async function saveAuto(listingId: string, channel: "meta" | "google", data?: ReturnType<typeof combine>, error?: string) {
  const cur = await repo.findAd(listingId, channel);
  const source = channel === "meta" ? "meta" : "google_ads";
  if (error) {
    // Keep the last good numbers; show the error on auto cards only.
    if (cur && cur.source === source) await repo.upsertAd(listingId, channel, { status: cur.status, error: error.slice(0, 300) });
    return;
  }
  if (!data) {
    // No campaign matches (any more): an auto card goes back to typed-in.
    if (cur && cur.source === source) await repo.upsertAd(listingId, channel, { status: cur.status, source: "manual", campaigns: null, error: null });
    return;
  }
  const same = cur && cur.source === source && cur.status === data.status && cur.reach === data.reach && cur.clicks === data.clicks
    && cur.leads === data.leads && cur.spend === data.spend && cur.campaigns === data.campaigns && !cur.error;
  if (same) return;
  // Agent-owned fields (campaignRef, adLink, note, budget) aren't touched.
  await repo.upsertAd(listingId, channel, { ...data, source, error: null, updatedByEmail: "auto" });
}

/** Twice daily: Meta Ads + Google Ads campaigns onto every live listing's cards. */
export async function refreshPaidAds() {
  const sources = { meta: metaConfigured() ? metaCampaigns : null, google: googleAdsConfigured() ? googleCampaigns : null };
  if (!sources.meta && !sources.google) return { skipped: "Neither Meta Ads nor Google Ads is connected." };
  const rows = await liveListings(ADS_LIVE);
  const ads = rows.length ? await repo.listAllForListings(rows.map(r => r.id)) : [];
  const tally: Record<string, number> = { listings: rows.length, meta: 0, google: 0 };
  const errors: string[] = [];
  for (const ch of ["meta", "google"] as const) {
    const load = sources[ch];
    if (!load) continue;
    let all: Campaign[];
    try {
      all = await load();
    } catch (e) {
      const msg = `${ch === "meta" ? "Meta Ads" : "Google Ads"}: ${e instanceof Error ? e.message : String(e)}`;
      errors.push(msg);
      for (const l of rows) await saveAuto(l.id, ch, undefined, msg);
      continue;
    }
    for (const l of rows) {
      const ref = ads.find(a => a.listingId === l.id && a.channel === ch)?.campaignRef;
      const hits = matchCampaigns(l.address, ref, all);
      await saveAuto(l.id, ch, hits.length ? combine(hits) : undefined);
      if (hits.length) tally[ch] = (tally[ch] ?? 0) + 1;
    }
  }
  const status = { at: Date.now(), tally, errors };
  await setSetting("ads:lastSync", status, "system");
  logger.info("Paid ads refresh", status);
  return status;
}
