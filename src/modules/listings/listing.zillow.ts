// Zillow page check: open a listing's public Zillow page in a plain headless browser and read
// "N views · M saves · D days on Zillow", plus status/price/contingency from the page's embedded data.
// Ported from Viktor's zillow_pages.py WITHOUT its evasion: no residential proxy, no disguised browser,
// no retry-until-unblocked. If Zillow shows a bot check, the check records "blocked" and stops.
// Zillow's terms prohibit automated scraping: this runs at low volume (Mon + Thu, live listings only).
//
// Runs only in the browser worker (npm run worker): job "zillow.checkPage" { listingId }.
import { weekOf } from "../../shared/launch-steps.js";
import { logger } from "../../utils/logger.js";
import { enqueueUnique } from "../jobs/job.service.js";
import { detectBlock, withBrowserPage } from "../cma-builder/providers/browser/browser-pool.js";
import type { ListingRow, ZillowCheck, ZillowPage } from "./listing.model.js";
import * as repo from "./listing.repository.js";

export const JOB_ZILLOW_CHECK = "zillow.checkPage";
/** Checked by the Mon/Thu task: live listings, plus Preparing ones the agent already linked. */
const LIVE = ["Coming soon", "Active", "Under contract"];
// Zillow's own hosts plus the bot-protection hosts it loads: blocking those would be a way around the check.
const ALLOWED_HOSTS = ["zillow.com", "*.zillow.com", "*.zillowstatic.com", "*.zg-api.com", "*.px-cloud.net", "*.px-cdn.net", "*.perimeterx.net", "*.pxchk.net", "*.px-client.net"];
const HISTORY = 30;

export type ZillowStats = { views: number; saves: number; daysOnZillow?: number; homeStatus?: string; price?: number; contingent?: boolean };

/** Pure parser (tested): page text + HTML → numbers, or null when the page has no views/saves block. */
export function parseZillowPage(text: string, html: string): ZillowStats | null {
  const flat = text.replace(/\s+/g, " ");
  const sep = String.raw`\s*(?:[|·•]\s*)?`; // Zillow separates these with "|", "·" or just spacing
  const m = flat.match(new RegExp(String.raw`([\d,]+)${sep}views?${sep}([\d,]+)${sep}saves?`, "i"));
  if (!m) return null;
  const out: ZillowStats = { views: Number(m[1]!.replace(/,/g, "")), saves: Number(m[2]!.replace(/,/g, "")) };
  const d = flat.match(new RegExp(String.raw`(\d+)\s*(days?|hours?|minutes?)${sep}on Zillow`, "i"));
  if (d) out.daysOnZillow = /day/i.test(d[2]!) ? Number(d[1]) : 0;
  const status = html.match(/\\?"homeStatus\\?":\\?"([A-Z_]+)/);
  if (status) out.homeStatus = status[1];
  const price = html.match(/\\?"price\\?":(\d{4,9})[,}]/);
  // Only trust the embedded price if the same price is shown on the page (it could be a nearby home's).
  if (price && flat.includes(`$${Number(price[1]).toLocaleString("en-US")}`)) out.price = Number(price[1]);
  const contingent = html.match(/\\?"contingentListingType\\?":\\?"?([A-Za-z_]+)/);
  if (contingent && contingent[1]!.toLowerCase() !== "null") out.contingent = true;
  return out;
}

/** Zillow status → Hub status. Only used to move forward (Coming soon → Active → Under contract → Closed). */
const STATUS_ORDER = ["Preparing", "Coming soon", "Active", "Under contract", "Closed"];
export function hubStatusFromZillow(homeStatus?: string, contingent?: boolean): string | undefined {
  const z = (homeStatus ?? "").toUpperCase();
  if (z === "SOLD" || z === "RECENTLY_SOLD") return "Closed";
  if (z === "PENDING") return "Under contract";
  if (z === "FOR_SALE") return contingent ? "Under contract" : "Active";
  if (z === "COMING_SOON" || z === "PRE_FORECLOSURE_COMING_SOON") return "Coming soon";
  return undefined;
}

const streetNo = (address: string) => address.match(/^\s*(\d+)/)?.[1] ?? "";
const lookupUrl = (address: string) => `https://www.zillow.com/homes/${encodeURIComponent(address.replace(/\s+/g, "-")).replace(/%2C/gi, ",")}_rb/`;

type ReadResult = { result: "ok"; url: string; stats: ZillowStats } | { result: Exclude<ZillowCheck["result"], "ok">; message: string; url?: string };

/** One plain attempt: the agent's Zillow link, else Zillow's address lookup and the card with our street number. */
export async function readZillowPage(address: string, link: string | undefined, signal: AbortSignal): Promise<ReadResult> {
  return withBrowserPage({ allowedHosts: ALLOWED_HOSTS, timeoutMs: 120_000, signal, label: "Zillow page" }, async ({ page }) => {
    const settle = () => page.waitForTimeout(6000);
    await page.goto(link ?? lookupUrl(address), { waitUntil: "domcontentloaded" });
    await settle();
    let block = await detectBlock(page);
    if (block) return { result: "blocked", message: `Zillow showed a ${block}. Not retried.` };
    const no = streetNo(address);
    if (!page.url().includes("/homedetails/")) {
      const hrefs = await page.$$eval("a[href*='/homedetails/']", els => els.map(e => (e as HTMLAnchorElement).href));
      const hit = hrefs.find(h => no && h.includes(`/${no}-`));
      if (!hit) return { result: "not_found", message: "No Zillow page found for this address. Paste the Zillow link under Details." };
      await page.goto(hit, { waitUntil: "domcontentloaded" });
      await settle();
      block = await detectBlock(page);
      if (block) return { result: "blocked", message: `Zillow showed a ${block} on the home page. Not retried.` };
    }
    const url = page.url().split("?")[0]!;
    if (!link && no && !url.includes(`/${no}-`)) return { result: "not_found", url, message: "The Zillow page found doesn't match this address. Paste the Zillow link under Details." };
    const stats = parseZillowPage(await page.innerText("body"), await page.content());
    if (!stats) return { result: "no_stats", url, message: "The Zillow page has no views/saves yet (off market, or not listed)." };
    return { result: "ok", url, stats };
  });
}

/** Job handler: check one listing's Zillow page and save what was found. */
export async function checkZillowPage(listingId: string, signal = AbortSignal.timeout(150_000)) {
  const l = await repo.findListingById(listingId);
  if (!l) return;
  const at = new Date().toISOString();
  let r: ReadResult;
  try {
    r = await readZillowPage(l.address, l.links.zillow, signal);
  } catch (e) {
    r = { result: "error", message: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
  }
  const prev: ZillowPage = l.zillowPage ?? {};
  if (r.result !== "ok") {
    await repo.updateListing(l.id, { zillowPage: { ...prev, lastCheck: { at, result: r.result, message: r.message } } });
    logger.info("zillow check", { listingId, result: r.result, message: r.message });
    return { result: r.result, message: r.message };
  }
  const saved = await saveZillowStats(l, r.stats, { url: r.url, at, source: "check" });
  logger.info("zillow check", { listingId, result: "ok", ...saved });
  return { result: "ok" as const, ...saved };
}

/** Saves numbers read off a Zillow page (automatic check or the agent's paste): totals, history, week, status/price. */
async function saveZillowStats(l: ListingRow, stats: ZillowStats, opts: { url?: string; at: string; source: "check" | "paste" }) {
  const prev: ZillowPage = l.zillowPage ?? {};
  const url = opts.url ?? prev.url ?? l.links.zillow;
  const history = [...(prev.history ?? []), { at: opts.at, views: stats.views, saves: stats.saves }].slice(-HISTORY);
  const statusMoved = await applyStatusAndPrice(l, stats);
  const note = opts.source === "paste" ? " · pasted from Zillow" : "";
  await repo.updateListing(l.id, {
    zillowPage: {
      ...(url ? { url } : {}), views: stats.views, saves: stats.saves, checkedAt: opts.at, history,
      ...(stats.price ? { price: stats.price } : prev.price ? { price: prev.price } : {}),
      ...(stats.homeStatus ? { homeStatus: stats.homeStatus } : prev.homeStatus ? { homeStatus: prev.homeStatus } : {}),
      ...(stats.daysOnZillow !== undefined ? { daysOnZillow: stats.daysOnZillow } : {}),
      lastCheck: { at: opts.at, result: "ok", message: `${stats.views} views · ${stats.saves} saves${statusMoved.length ? ` · ${statusMoved.join(", ")}` : ""}${note}` },
    },
    ...(url && !l.links.zillow ? { links: { ...l.links, zillow: url } } : {}),
  });
  const week = await writeWeek(l, prev.history ?? [], stats, Date.parse(opts.at));
  return { views: stats.views, saves: stats.saves, price: stats.price, daysOnZillow: stats.daysOnZillow, week, statusMoved };
}

/**
 * Pure parser (tested) for "Paste from Zillow": the agent selects all on their Zillow listing page and pastes it.
 * Text only (no embedded data), so no status; the price is the one shown right before the beds count.
 * Returns an error message when the text has no views/saves or names a different street.
 */
export function parsePastedZillow(text: string, address: string): { stats: ZillowStats } | { error: string } {
  const flat = text.replace(/\s+/g, " ");
  const stats = parseZillowPage(flat, "");
  if (!stats) return { error: "No views and saves found. On the Zillow listing page press Ctrl+A, then Ctrl+C, and paste everything here." };
  const no = streetNo(address);
  const street = address.replace(/^\s*\d+[a-z]?\s+/i, "").replace(/^(n|s|e|w|north|south|east|west)\s+/i, "").split(/[\s,#]+/)[0] ?? "";
  const low = flat.toLowerCase();
  if ((no && !low.includes(no)) || (street.length > 2 && !low.includes(street.toLowerCase()))) {
    return { error: `This doesn't look like the Zillow page for ${address.split(",")[0]}. Open that listing on Zillow and copy it again.` };
  }
  const price = flat.match(/\$([\d,]{5,11})\s*(?:\d+\s*(?:bd|beds?)\b)/i);
  if (price) stats.price = Number(price[1]!.replace(/,/g, ""));
  return { stats };
}

/** "Paste from Zillow" on the listing page. */
export async function pasteZillow(l: ListingRow, text: string, url?: string) {
  const parsed = parsePastedZillow(text, l.address);
  if ("error" in parsed) return parsed;
  return saveZillowStats(l, parsed.stats, { url, at: new Date().toISOString(), source: "paste" });
}

/** Forward-only status and list-price changes, each recorded on the seller feed. */
async function applyStatusAndPrice(l: ListingRow, s: ZillowStats) {
  const changes: string[] = [];
  const patch: Partial<Pick<ListingRow, "status" | "priceCents">> = {};
  const next = hubStatusFromZillow(s.homeStatus, s.contingent);
  const cur = STATUS_ORDER.indexOf(l.status);
  if (next && cur >= 0 && STATUS_ORDER.indexOf(next) > cur) {
    patch.status = next;
    const title = next === "Closed" ? `Sold${s.price ? ` for $${s.price.toLocaleString("en-US")}` : ""}` : next === "Under contract" ? "Under contract" : `Now ${next.toLowerCase()}`;
    await repo.insertEvent({ listingId: l.id, kind: "update", status: "published", title, body: "Updated automatically from the listing's Zillow page.", source: "zillow" });
    changes.push(`status ${l.status} → ${next}`);
  }
  const forSale = ["FOR_SALE", "COMING_SOON"].includes((s.homeStatus ?? "").toUpperCase());
  if (s.price && s.price > 1000 && forSale && l.priceCents !== s.price * 100) {
    patch.priceCents = s.price * 100;
    if (l.priceCents) {
      const dir = s.price * 100 < l.priceCents ? "Price reduced" : "Price updated";
      await repo.insertEvent({ listingId: l.id, kind: "price", status: "published", title: `${dir} to $${s.price.toLocaleString("en-US")}`, body: "Updated automatically from the listing's Zillow page.", source: "zillow" });
    }
    changes.push(`price → $${s.price.toLocaleString("en-US")}`);
  }
  if (Object.keys(patch).length) await repo.updateListing(l.id, patch);
  return changes;
}

/** This week's Zillow views/saves = growth since the last check before this week (page totals are lifetime). */
async function writeWeek(l: ListingRow, history: { at: string; views: number; saves: number }[], s: ZillowStats, now: number) {
  const wk = weekOf(now);
  const cur = await repo.findMetric(l.id, wk);
  if (cur?.zillowDays) return "email-wins"; // daily report emails are more exact
  const weekStart = Date.parse(`${wk}T00:00:00Z`);
  const before = [...history].reverse().find(h => Date.parse(h.at) < weekStart);
  let views: number, saves: number;
  if (before) {
    views = Math.max(0, s.views - before.views);
    saves = Math.max(0, s.saves - before.saves);
  } else {
    // No check before this week: only a listing that went live this week gets its whole total.
    const fresh = (s.daysOnZillow ?? 99) <= (now - weekStart) / 864e5 + 1;
    const first = history[0];
    if (fresh) [views, saves] = [s.views, s.saves];
    else if (first) [views, saves] = [Math.max(0, s.views - first.views), Math.max(0, s.saves - first.saves)];
    else return "baseline"; // first ever check of an older listing: wait for the next one to measure growth
  }
  const auto = [...new Set([...(cur?.auto ?? []), "zillow"])];
  const { id: _id, listingId: _l, weekOf: _w, createdAt: _c, updatedAt: _u, ...rest } = cur ?? ({} as Record<string, unknown>);
  await repo.upsertMetric(l.id, wk, { ...(rest as object), zillowViews: views, zillowSaves: saves, auto, enteredByEmail: (cur?.enteredByEmail as string | undefined) ?? "auto" });
  return { weekOf: wk, views, saves };
}

/** Mon/Thu task: queue a check for each live listing (one job each, so one block doesn't stop the rest). */
export async function queueZillowChecks() {
  const rows = (await repo.listByStatus([...LIVE, "Preparing"])).filter(l => LIVE.includes(l.status) || !!l.links.zillow);
  let queued = 0;
  for (const l of rows) if (await enqueueUnique(JOB_ZILLOW_CHECK, { listingId: l.id }, "listingId")) queued++;
  return { listings: rows.length, queued };
}
