// Zillow page check: open a listing's public Zillow page in a headless browser and read
// "N views · M saves · D days on Zillow", plus status/price/contingency from the page's embedded data.
// Three modes, all run in the worker (npm run worker):
//  - plain (job "zillow.checkPage": "Check Zillow now" without a Firecrawl key): the real headless browser, one
//    try; a bot check is recorded as "blocked". With FIRECRAWL_API_KEY set, zillow.checkPage uses firecrawl and
//    the Mon/Thu task (cron zillow-pages) queues it for every live listing.
//  - stealth (job "zillow.connect": "Connect to Zillow" on the listing page): Viktor's zillow_pages.py approach:
//    residential proxy (ZILLOW_PROXY_URL), a browser disguised as desktop Chrome, human-paced browsing, and on
//    a bot check a retry with a fresh context and new proxy session (ZILLOW_MAX_ATTEMPTS). No CAPTCHA solving.
//  - firecrawl (also job "zillow.connect", used instead of stealth when FIRECRAWL_API_KEY is set): Firecrawl
//    fetches the page on its own servers and proxies and returns markdown + raw HTML. No local browser. It also
//    reads the property details (beds, baths, sq ft, HOA, taxes, price history) into zillowPage.facts.
// Zillow's terms prohibit automated scraping: keep this at low volume.
import { weekOf } from "../../shared/launch-steps.js";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { config } from "../../config/index.js";
import { FirecrawlError, firecrawlConfigured, scrape as firecrawlScrape } from "../../integrations/firecrawl/firecrawl.client.js";
import { logger } from "../../utils/logger.js";
import { wakeWorker } from "../cma-builder/worker-wake.js";
import { enqueueUnique } from "../jobs/job.service.js";
import { detectBlock, type Stealth, withBrowserPage } from "../cma-builder/providers/browser/browser-pool.js";
import { CancelledError } from "../cma-builder/providers/provider.types.js";
import type { ListingRow, ZillowCheck, ZillowConnect, ZillowFacts, ZillowPage } from "./listing.model.js";
import * as repo from "./listing.repository.js";

export const JOB_ZILLOW_CHECK = "zillow.checkPage";
export const JOB_ZILLOW_CONNECT = "zillow.connect";
/** Checked by the Mon/Thu task: live listings, plus Preparing ones the agent already linked. */
const LIVE = ["Coming soon", "Active", "Under contract"];
// Zillow's own hosts plus the bot-protection hosts it loads: blocking those would be a way around the check.
const ALLOWED_HOSTS = ["zillow.com", "*.zillow.com", "*.zillowstatic.com", "*.zg-api.com", "*.px-cloud.net", "*.px-cdn.net", "*.perimeterx.net", "*.pxchk.net", "*.px-client.net"];
const HISTORY = 30;

export type ZillowStats = { views: number; saves: number; daysOnZillow?: number; homeStatus?: string; price?: number; contingent?: boolean; facts?: ZillowFacts };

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

export type ReadResult = { result: "ok"; url: string; stats: ZillowStats } | { result: Exclude<ZillowCheck["result"], "ok">; message: string; url?: string };

const rand = (min: number, max: number) => min + Math.random() * (max - min);

/** ZILLOW_PROXY_URL → Playwright proxy, with "{session}" replaced by a fresh id (new IP on sticky-session gateways). */
export function proxyFor(url: string | undefined, session = randomBytes(5).toString("hex")): Stealth["proxy"] {
  if (!url) return undefined;
  const u = new URL(url.replaceAll("{session}", session));
  return {
    server: `${u.protocol}//${u.host}`,
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
  };
}

/** Looks around like a person: a few mouse moves, scrolls down the page, pauses. */
async function browseLikeAPerson(page: Page) {
  const { width, height } = page.viewportSize() ?? { width: 1536, height: 864 };
  for (let i = 0; i < 3; i++) await page.mouse.move(rand(100, width - 100), rand(100, height - 100), { steps: Math.round(rand(8, 20)) }).catch(() => {});
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, rand(250, 600)).catch(() => {});
    await page.waitForTimeout(rand(500, 1300));
  }
  await page.waitForTimeout(rand(800, 2000));
}

/** Waits like a slow sleep but stops at once when the job is cancelled. */
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new CancelledError());
    const t = setTimeout(() => (signal.removeEventListener("abort", stop), resolve()), ms);
    const stop = () => (clearTimeout(t), reject(new CancelledError()));
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** One attempt: the agent's Zillow link, else Zillow's address lookup and the card with our street number. */
async function readOnce(address: string, link: string | undefined, signal: AbortSignal, stealth: Stealth | undefined, shotsDir?: string): Promise<ReadResult> {
  return withBrowserPage({ allowedHosts: ALLOWED_HOSTS, timeoutMs: 120_000, signal, label: "Zillow page", stealth }, async ({ page }) => {
    const settle = async () => {
      if (stealth) await browseLikeAPerson(page);
      else await page.waitForTimeout(6000);
    };
    const open = async (url: string, referer?: string) => {
      await page.goto(url, { waitUntil: "domcontentloaded", ...(referer ? { referer } : {}) });
      if (stealth) await page.waitForLoadState("networkidle", { timeout: 12_000 }).catch(() => {});
      await settle();
    };
    /** CLI --shots: keep a screenshot + HTML of every bot check, to see what Zillow showed. */
    const shoot = async (why: string) => {
      if (!shotsDir) return;
      await mkdir(shotsDir, { recursive: true });
      const base = join(shotsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${why}`);
      await page.screenshot({ path: `${base}.png`, fullPage: false }).catch(() => {});
      await writeFile(`${base}.html`, `<!-- ${page.url()} -->\n${await page.content().catch(() => "")}`);
    };
    if (stealth) {
      // Arrive the way people do: Zillow's home page first, then the listing.
      await open("https://www.zillow.com/", "https://www.google.com/");
      const first = await detectBlock(page);
      if (first) return (await shoot("home"), { result: "blocked", message: `Zillow showed a ${first} on its home page.` });
    }
    await open(link ?? lookupUrl(address), stealth ? "https://www.zillow.com/" : undefined);
    let block = await detectBlock(page);
    if (block) return (await shoot("lookup"), { result: "blocked", message: `Zillow showed a ${block}.` });
    const no = streetNo(address);
    if (!page.url().includes("/homedetails/")) {
      const hrefs = await page.$$eval("a[href*='/homedetails/']", els => els.map(e => (e as HTMLAnchorElement).href));
      const hit = hrefs.find(h => no && h.includes(`/${no}-`));
      if (!hit) return { result: "not_found", message: "No Zillow page found for this address. Paste the Zillow link under Details." };
      const from = page.url();
      await open(hit, from);
      block = await detectBlock(page);
      if (block) return (await shoot("listing"), { result: "blocked", message: `Zillow showed a ${block} on the listing page.` });
    }
    const url = page.url().split("?")[0]!;
    if (!link && no && !url.includes(`/${no}-`)) return { result: "not_found", url, message: "The Zillow page found doesn't match this address. Paste the Zillow link under Details." };
    const stats = parseZillowPage(await page.innerText("body"), await page.content());
    if (!stats) return { result: "no_stats", url, message: "The Zillow page has no views/saves yet (off market, or not listed)." };
    return { result: "ok", url, stats };
  });
}

// ---------- Firecrawl ----------

/** Firecrawl markdown → plain text: drops images, keeps link text, removes bold/italic markers. */
export function markdownToText(md: string) {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_]{1,3}/g, " ");
}

const num = (v: string | undefined) => {
  if (!v) return undefined;
  const n = Number(v.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

/** Pure parser (tested): Zillow page markdown (from Firecrawl) → property details. Missing ones are left out. */
export function parseZillowFacts(md: string): ZillowFacts {
  const text = markdownToText(md);
  const facts: ZillowFacts = {};
  // The facts section is "- Label: value" bullets; the first occurrence of each label wins.
  const fields = new Map<string, string>();
  for (const m of text.matchAll(/^\s*-\s+([^:\n]{2,60}):\s*(.+?)\s*$/gm)) {
    const k = m[1]!.trim().toLowerCase();
    if (!fields.has(k)) fields.set(k, m[2]!.trim());
  }
  const get = (k: string) => fields.get(k);
  const first = (v: string | undefined) => v?.match(/\$?\s*([\d,]+(?:\.\d+)?)/)?.[1];
  facts.beds = num(first(get("bedrooms")));
  facts.baths = num(first(get("bathrooms")));
  facts.sqft = num(first(get("total interior livable area")));
  facts.yearBuilt = num(first(get("year built")));
  facts.homeType = get("home type");
  const hoa = get("hoa fee");
  if (hoa) {
    const v = num(first(hoa));
    if (v !== undefined) facts.hoaMonthly = /annual|year/i.test(hoa) ? Math.round(v / 12) : /quarter/i.test(hoa) ? Math.round(v / 3) : v;
  }
  facts.pricePerSqft = num(first(get("price per square foot")));
  facts.annualTax = num(first(get("annual tax amount")));
  facts.taxAssessed = num(first(get("tax assessed value")));
  facts.mlsNumber = text.match(/MLS\s*#\s*:?\s*([A-Z0-9-]{4,})/i)?.[1];
  facts.zestimate = num(text.match(/(?<!Rent\s)Zestimate®?\s*\$([\d,]{4,})/)?.[1]);
  facts.rentZestimate = num(text.match(/Rent Zestimate®?\s*\$([\d,]{3,})/)?.[1]);
  // Price history table rows: | 11/25/2026 | Price change | $355,000-3.8%$209/sqft |
  const history: NonNullable<ZillowFacts["priceHistory"]> = [];
  for (const m of md.matchAll(/^\|\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*\|\s*([^|]+?)\s*\|\s*([^|]*)\|/gm)) {
    const price = num(m[3]!.match(/\$([\d,]{3,})/)?.[1]);
    history.push({ date: m[1]!, event: m[2]!.trim(), ...(price ? { price } : {}) });
    if (history.length >= 20) break;
  }
  if (history.length) facts.priceHistory = history;
  for (const k of Object.keys(facts) as (keyof ZillowFacts)[]) if (facts[k] === undefined) delete facts[k];
  return facts;
}

const BOT_WALL = /press (and|&) hold|verify you are (a )?human|are you a robot|access to this page has been denied|px-captcha|unusual traffic/i;

/** One Firecrawl attempt: the agent's Zillow link, else Zillow's address lookup and the page with our street number. */
async function readViaFirecrawl(address: string, link: string | undefined, signal: AbortSignal, save?: (name: string, body: string) => Promise<void>): Promise<ReadResult> {
  const fetchPage = (url: string) => firecrawlScrape(url, { proxy: config.firecrawl.proxy, signal });
  const no = streetNo(address);
  let page = await fetchPage(link ?? lookupUrl(address));
  await save?.("first", page.markdown);
  if (BOT_WALL.test(page.markdown.slice(0, 5000))) return { result: "blocked", message: "Zillow showed Firecrawl a bot check." };
  if (!page.url.includes("/homedetails/")) {
    const hit = page.links.find(h => h.includes("/homedetails/") && no && h.includes(`/${no}-`));
    if (!hit) return { result: "not_found", message: "No Zillow page found for this address. Paste the Zillow link under Details." };
    page = await fetchPage(hit);
    await save?.("listing", page.markdown);
    if (BOT_WALL.test(page.markdown.slice(0, 5000))) return { result: "blocked", message: "Zillow showed Firecrawl a bot check on the listing page." };
  }
  await save?.("listing.html", page.rawHtml);
  const url = page.url.split("?")[0]!;
  if (!link && no && !url.includes(`/${no}-`)) return { result: "not_found", url, message: "The Zillow page found doesn't match this address. Paste the Zillow link under Details." };
  const stats = parseZillowPage(markdownToText(page.markdown), page.rawHtml);
  if (!stats) return { result: "no_stats", url, message: "The Zillow page has no views/saves yet (off market, or not listed)." };
  const facts = parseZillowFacts(page.markdown);
  if (Object.keys(facts).length) stats.facts = facts;
  return { result: "ok", url, stats };
}

/** CLI --shots with Firecrawl: keep what Firecrawl returned (markdown + raw HTML), to see what Zillow showed. */
function saver(dir: string) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return async (name: string, body: string) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${stamp}-firecrawl-${name}${name.includes(".") ? "" : ".md"}`), body);
  };
}

/**
 * Reads a listing's Zillow page. On a bot check (or a network error, e.g. a dead proxy IP) it waits and tries
 * again in a fresh browser context with a new proxy session, up to ZILLOW_MAX_ATTEMPTS times.
 */
export type ReadMode = "plain" | "stealth" | "firecrawl";
export async function readZillowPage(
  address: string,
  link: string | undefined,
  signal: AbortSignal,
  opts: { mode?: ReadMode; onAttempt?: (n: number, r: ReadResult | null, of: number) => void | Promise<void>; shotsDir?: string } = {},
): Promise<ReadResult & { attempts: number }> {
  const stealth = opts.mode === "stealth";
  const viaFirecrawl = opts.mode === "firecrawl";
  const { proxyUrl } = config.zillowCheck;
  // Plain: one try, direct connection (as before). Stealth: proxy + disguise + retries.
  // Firecrawl: it already retries with stealth proxies itself, so at most 2 tries (each one costs credits).
  const maxAttempts = stealth ? config.zillowCheck.maxAttempts : viaFirecrawl ? Math.min(2, config.zillowCheck.maxAttempts) : 1;
  const save = viaFirecrawl && opts.shotsDir ? saver(opts.shotsDir) : undefined;
  let last: ReadResult = { result: "error", message: "Not tried." };
  for (let n = 1; n <= maxAttempts; n++) {
    const st: Stealth | undefined = stealth ? { proxy: proxyFor(proxyUrl) } : undefined;
    await opts.onAttempt?.(n, null, maxAttempts);
    try {
      last = viaFirecrawl ? await readViaFirecrawl(address, link, signal, save) : await readOnce(address, link, signal, st, opts.shotsDir);
    } catch (e) {
      if (signal.aborted || e instanceof CancelledError) throw e;
      if (e instanceof FirecrawlError && !e.retryable) {
        last = { result: "error", message: e.message };
        await opts.onAttempt?.(n, last, maxAttempts);
        return { ...last, attempts: n }; // bad key, no credits, unsupported site: another try won't help
      }
      last = { result: "error", message: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
    }
    await opts.onAttempt?.(n, last, maxAttempts);
    if (last.result !== "blocked" && last.result !== "error") return { ...last, attempts: n };
    if (n < maxAttempts) {
      logger.info("zillow check: retrying", { attempt: n, result: last.result, message: last.message });
      await pause(viaFirecrawl ? rand(5_000, 10_000) : rand(15_000, 45_000) * n, signal); // back off a little more each time
    }
  }
  if ("message" in last) last = { ...last, message: maxAttempts > 1 ? `${last.message} Tried ${maxAttempts} times.` : `${last.message} Not retried.` };
  return { ...last, attempts: maxAttempts };
}

/** Job handler: check one listing's Zillow page and save what was found. */
// Firecrawl when its key is set (2 tries of up to ~2 minutes each), else one plain-browser try.
export async function checkZillowPage(listingId: string, signal = AbortSignal.timeout(firecrawlConfigured() ? 300_000 : 150_000)) {
  const l = await repo.findListingById(listingId);
  if (!l) return;
  const at = new Date().toISOString();
  let r: ReadResult;
  try {
    r = await readZillowPage(l.address, l.links.zillow, signal, { mode: firecrawlConfigured() ? "firecrawl" : "plain" });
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

/** Writes the "Connect to Zillow" progress onto the listing (re-read first so other Zillow fields are kept). */
export async function setZillowConnect(listingId: string, connect: ZillowConnect) {
  const l = await repo.findListingById(listingId);
  if (!l) return;
  await repo.updateListing(l.id, { zillowPage: { ...(l.zillowPage ?? {}), connect } });
}

/** Which read "Connect to Zillow" uses: Firecrawl when its key is set, else the proxy + disguised browser. */
export const connectMode = (): ReadMode => (firecrawlConfigured() ? "firecrawl" : "stealth");

/**
 * Job handler for "Connect to Zillow": Firecrawl, or the stealth read (proxy + disguise + retries). Progress is written to
 * zillowPage.connect on every attempt so the listing page can show it; numbers are saved like any check.
 */
// Capped under the job queue's 15-minute stale-running window, so the job is never claimed twice.
export async function connectZillowPage(listingId: string, signal = AbortSignal.timeout(Math.min(config.zillowCheck.maxAttempts * 210_000, 14 * 60_000))) {
  const l = await repo.findListingById(listingId);
  if (!l) return;
  let r: ReadResult & { attempts?: number };
  try {
    const mode = connectMode();
    r = await readZillowPage(l.address, l.links.zillow, signal, {
      mode,
      onAttempt: async (n, a, of) => {
        const message = !a ? `${mode === "firecrawl" ? "Fetching Zillow through Firecrawl" : "Opening Zillow"} (attempt ${n} of ${of})…` : a.result === "ok" ? "Reading the page…" : `Attempt ${n} of ${of}: ${a.message}${n < of ? " Trying again shortly with a new connection." : ""}`;
        await setZillowConnect(listingId, { at: new Date().toISOString(), state: "running", message, attempt: n, attempts: of });
      },
    });
  } catch (e) {
    r = { result: "error", message: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
  }
  const at = new Date().toISOString();
  if (r.result !== "ok") {
    await setZillowConnect(listingId, { at, state: r.result, message: r.message, attempts: r.attempts });
    logger.info("zillow connect", { listingId, result: r.result, message: r.message });
    return { result: r.result, message: r.message };
  }
  const fresh = (await repo.findListingById(listingId)) ?? l;
  const saved = await saveZillowStats(fresh, r.stats, { url: r.url, at, source: "connect" });
  await setZillowConnect(listingId, { at, state: "ok", message: "Connected.", attempts: r.attempts });
  logger.info("zillow connect", { listingId, result: "ok", ...saved });
  return { result: "ok" as const, ...saved };
}

/** Saves numbers read off a Zillow page (automatic check or the agent's paste): totals, history, week, status/price. */
async function saveZillowStats(l: ListingRow, stats: ZillowStats, opts: { url?: string; at: string; source: "check" | "paste" | "connect" }) {
  const prev: ZillowPage = l.zillowPage ?? {};
  // Zillow sometimes shows "-- days on Zillow": count from the latest "Listed for sale" in the price history instead.
  if (stats.daysOnZillow === undefined) {
    const d = daysSinceListed(stats.facts?.priceHistory ?? prev.facts?.priceHistory, Date.parse(opts.at));
    if (d !== undefined) stats = { ...stats, daysOnZillow: d };
  }
  const url = opts.url ?? prev.url ?? l.links.zillow;
  const history = [...(prev.history ?? []), { at: opts.at, views: stats.views, saves: stats.saves }].slice(-HISTORY);
  const statusMoved = await applyStatusAndPrice(l, stats);
  const note = opts.source === "paste" ? " · pasted from Zillow" : opts.source === "connect" ? " · Connect to Zillow" : "";
  await repo.updateListing(l.id, {
    zillowPage: {
      ...(url ? { url } : {}), views: stats.views, saves: stats.saves, checkedAt: opts.at, history,
      ...(stats.price ? { price: stats.price } : prev.price ? { price: prev.price } : {}),
      ...(stats.homeStatus ? { homeStatus: stats.homeStatus } : prev.homeStatus ? { homeStatus: prev.homeStatus } : {}),
      ...(stats.daysOnZillow !== undefined ? { daysOnZillow: stats.daysOnZillow } : {}),
      ...(stats.facts ? { facts: { ...stats.facts, ...(stats.facts.priceHistory ? {} : prev.facts?.priceHistory ? { priceHistory: prev.facts.priceHistory } : {}) } } : prev.facts ? { facts: prev.facts } : {}),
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
  let estimated = false;
  if (before) {
    views = Math.max(0, s.views - before.views);
    saves = Math.max(0, s.saves - before.saves);
  } else {
    // No check before this week: only a listing that went live this week gets its whole total.
    const daysThisWeek = Math.min(7, Math.floor((now - weekStart) / 864e5) + 1);
    const fresh = (s.daysOnZillow ?? 99) <= daysThisWeek;
    const first = history[0];
    if (fresh) [views, saves] = [s.views, s.saves];
    else if (s.daysOnZillow !== undefined) {
      // Older listing, no earlier check to subtract: estimate this week's share of the lifetime totals.
      // Re-estimated on every check this week; from next week on it's the exact growth.
      [views, saves] = [estimateWeek(s.views, s.daysOnZillow, daysThisWeek), estimateWeek(s.saves, s.daysOnZillow, daysThisWeek)];
      estimated = true;
    } else if (first) [views, saves] = [Math.max(0, s.views - first.views), Math.max(0, s.saves - first.saves)];
    else return "baseline"; // first ever check of an older listing, days unknown: wait for the next one to measure growth
  }
  const auto = [...new Set([...(cur?.auto ?? []), "zillow"])].filter(a => estimated || a !== ZILLOW_ESTIMATE);
  if (estimated && !auto.includes(ZILLOW_ESTIMATE)) auto.push(ZILLOW_ESTIMATE);
  const { id: _id, listingId: _l, weekOf: _w, createdAt: _c, updatedAt: _u, ...rest } = cur ?? ({} as Record<string, unknown>);
  await repo.upsertMetric(l.id, wk, { ...(rest as object), zillowViews: views, zillowSaves: saves, auto, enteredByEmail: (cur?.enteredByEmail as string | undefined) ?? "auto" });
  return { weekOf: wk, views, saves, ...(estimated ? { estimated } : {}) };
}

/** Marks a week whose Zillow views/saves were estimated from lifetime totals (shown as "est." on the listing page). */
export const ZILLOW_ESTIMATE = "zillow-estimate";

/** Pure (tested): this week's share of a lifetime total, assuming an even pace since the listing went up. */
export function estimateWeek(total: number, daysOn: number, daysThisWeek: number) {
  if (daysOn <= daysThisWeek) return total;
  return Math.round((total * daysThisWeek) / Math.max(1, daysOn));
}

/** Pure (tested): days since the latest "Listed for sale" in Zillow's price history (M/D/YYYY), if any. */
export function daysSinceListed(history: ZillowFacts["priceHistory"], now: number): number | undefined {
  const listed = history?.find(h => /listed for sale/i.test(h.event));
  const m = listed?.date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return undefined;
  const t = Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  const days = Math.floor((now - t) / 864e5);
  return days >= 0 ? days : undefined;
}

/**
 * Mon/Thu task: queue a check for each live listing (one job each, so one block doesn't stop the rest).
 * Only with Firecrawl: the plain browser is blocked by Zillow, so without the key it would just mark every
 * listing "blocked". Each check uses Firecrawl credits (about 2 checks per live listing per week).
 */
export async function queueZillowChecks() {
  if (!firecrawlConfigured()) return { skipped: "FIRECRAWL_API_KEY isn't set" };
  const rows = (await repo.listByStatus([...LIVE, "Preparing"])).filter(l => LIVE.includes(l.status) || !!l.links.zillow);
  let queued = 0;
  for (const l of rows) if (await enqueueUnique(JOB_ZILLOW_CHECK, { listingId: l.id }, "listingId")) queued++;
  if (queued) await wakeWorker("zillow checks");
  return { listings: rows.length, queued };
}
