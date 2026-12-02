// Pure parsers (tested against saved pages): one Firecrawl page (markdown + raw HTML) → PortalPage data.
// Each portal embeds structured data in its HTML (Zillow, Realtor.com) and/or prints it as text (Redfin);
// both are read, the embedded data first. Untrusted input: numbers parsed, text cut to length.
import { markdownToText, parseZillowFacts, parseZillowPage } from "../../../shared/zillow-parse.js";
import { emptyPage, type PortalComp, type PortalPage, type PortalSchool } from "./portal.types.js";

type Json = Record<string, unknown>;
const MONTHS: Record<string, string> = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };

export const money = (s: string | undefined | null): number | undefined => {
  if (!s) return undefined;
  const m = s.replace(/\s/g, "").match(/\$?([\d,]+(?:\.\d+)?)([KkMm])?/);
  if (!m) return undefined;
  let n = Number(m[1]!.replace(/,/g, ""));
  if (m[2]) n *= /k/i.test(m[2]) ? 1_000 : 1_000_000;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
};
const numOf = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[,$\s]/g, "")) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const text = (v: unknown, max = 200): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return t || undefined;
};
/** "11/24/2026", "Nov 24, 2026", "2026-11-24T…" → "2026-11-24". */
export function isoDate(s: string | undefined): string | undefined {
  if (!s) return undefined;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
  m = s.match(/([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})/);
  if (m && MONTHS[m[1]!.toUpperCase()]) return `${m[3]}-${MONTHS[m[1]!.toUpperCase()]}-${m[2]!.padStart(2, "0")}`;
  return undefined;
}
/** "1114 N Waller Ave, Chicago, IL 60651" → parts. */
export function splitAddr(full: string): Pick<PortalComp, "address" | "city" | "state" | "zip"> {
  const parts = full.split(",").map(p => p.trim());
  const sz = (parts[2] ?? "").match(/([A-Z]{2})\s*(\d{5})?/);
  return { address: parts[0] ?? full, city: parts[1], state: sz?.[1], zip: sz?.[2] };
}
const nextData = (html: string): Json | null => {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]!) as Json;
  } catch {
    return null;
  }
};
const dig = (o: unknown, ...path: string[]): unknown => path.reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Json)[k] : undefined), o);
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "")) as T;

// ---------- Zillow ----------

/** "Listing updated: Nov 24, 2026 at 02:30pm" as the portal shows it (when the listing data last changed there). */
export function listingUpdatedFrom(markdown: string): string | undefined {
  const m = markdown.replace(/\*\*/g, "").match(/Listing updated:\s*([A-Z][a-z]+\.? \d{1,2}, \d{4})(?:\s*(?:at)?\s*(\d{1,2}:\d{2}\s*[ap]m))?/i);
  return m ? `${m[1]!.replace(/^([A-Z][a-z]{2})[a-z]*\.?/, "$1")}${m[2] ? ` at ${m[2].replace(/^0/, "").toLowerCase()}` : ""}` : undefined;
}
/** An ISO time → the same wording, in Chicago time. */
export function updatedText(iso: string | undefined): string | undefined {
  const d = iso ? new Date(iso) : undefined;
  if (!d || Number.isNaN(d.getTime())) return undefined;
  const day = d.toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).replace(/\s/g, "").toLowerCase();
  return `${day} at ${time}`;
}

export function parseZillow(markdown: string, html: string, url: string): PortalPage {
  const p = emptyPage("zillow", url);
  const flat = markdownToText(markdown);
  const stats = parseZillowPage(flat, html);
  const f = parseZillowFacts(markdown);
  // Embedded property data (gdpClientCache inside __NEXT_DATA__).
  let prop: Json = {};
  const nd = nextData(html);
  const cacheRaw = dig(nd, "props", "pageProps", "componentProps", "gdpClientCache");
  try {
    const cache = (typeof cacheRaw === "string" ? JSON.parse(cacheRaw) : cacheRaw) as Json | undefined;
    const hit = cache && Object.values(cache).find(v => v && typeof v === "object" && "property" in (v as Json));
    prop = ((hit as Json | undefined)?.property as Json) ?? {};
  } catch {
    /* the text below still has the main facts */
  }
  const reso = (prop.resoFacts as Json) ?? {};
  p.facts = clean({
    listPrice: numOf(prop.price) ?? stats?.price,
    status: text(prop.homeStatus) ?? stats?.homeStatus,
    beds: numOf(prop.bedrooms) ?? f.beds,
    baths: numOf(prop.bathrooms) ?? f.baths,
    sqft: numOf(prop.livingArea) ?? f.sqft,
    lotSqft: numOf(prop.lotSize) ?? numOf(reso.lotSize),
    yearBuilt: numOf(prop.yearBuilt) ?? numOf(reso.yearBuilt) ?? f.yearBuilt,
    propertyType: f.homeType ?? text(prop.homeType),
    stories: numOf(markdown.match(/Stories:\s*([\d.]+)/)?.[1]),
    garageSpaces: numOf(markdown.match(/Garage spaces:\s*(\d+)/)?.[1]),
    heating: text(markdown.match(/###### Heating\s+- ([^\n]+)/)?.[1], 60),
    cooling: text(markdown.match(/###### Cooling\s+- ([^\n]+)/)?.[1], 60),
    basement: text(markdown.match(/Basement:\s*([^\n]+)/)?.[1], 60),
    construction: text(markdown.match(/###### Materials\s+- ([^\n]+)/)?.[1], 60),
    annualTax: f.annualTax,
    hoaMonthly: f.hoaMonthly,
    pricePerSqft: f.pricePerSqft,
    mlsNumber: f.mlsNumber,
    parcel: text(markdown.match(/Parcel number:\s*([\d-]+)/)?.[1], 30),
    listDate: isoDate(markdown.match(/Date on market:\s*([\d/]+)/)?.[1]),
    daysOnSite: numOf(prop.daysOnZillow) ?? stats?.daysOnZillow,
    views: numOf(prop.pageViewCount) ?? stats?.views,
    saves: numOf(prop.favoriteCount) ?? stats?.saves,
    lat: numOf(prop.latitude),
    lng: numOf(prop.longitude),
  });
  const zest = numOf(prop.zestimate) ?? f.zestimate;
  const range = flat.match(/Estimated sales range\s*\$([\d,]+)\s*-\s*\$([\d,]+)/);
  if (zest) p.estimates.push(clean({ label: "Zestimate", value: zest, low: money(range?.[1]), high: money(range?.[2]) }));
  p.rentEstimate = numOf(prop.rentZestimate) ?? f.rentZestimate;
  const offer = flat.match(/#### \$([\d.]+K)\+\s*([^\n]{0,60}winning offer)/i) ?? markdown.match(/#### \$([\d.]+K)\+\s+([^\n]{0,60})/);
  if (offer) p.market = clean({ strongOffer: money(offer[1]), strongOfferChance: text(offer[2], 60) });
  p.history = (f.priceHistory ?? []).map(h => clean({ date: isoDate(h.date) ?? h.date, event: h.event, price: h.price }));
  // Public tax history table: | 2024 | $2,533 -18.3% | $15,900 -11.7% |
  const taxBlock = markdown.slice(markdown.indexOf("Public tax history"));
  for (const m of taxBlock.matchAll(/^\|\s*(\d{4})\s*\|\s*\$?([\d,]+)?[^|]*\|\s*\$?([\d,]+)?[^|]*\|/gm)) {
    p.taxes.push(clean({ year: Number(m[1]), tax: money(m[2]), assessed: money(m[3]) }));
    if (p.taxes.length >= 30) break;
  }
  // Comparable homes cards: [$280,000 \ 4 bd \ 1 ba \ 1.2k sqft \ 1114 N Waller Ave, Chicago, IL 60651 \ Closed … ![…](photo) … MLS ID #…](url)
  const compBlock = markdown.slice(markdown.indexOf("Comparable homes"), markdown.indexOf("## Price history") > 0 ? markdown.indexOf("## Price history") : undefined);
  for (const m of compBlock.matchAll(/^- \[\$([\d,]+)([\s\S]*?)\]\((https:\/\/www\.zillow\.com\/homedetails\/[^)]+)\)/gm)) {
    const body = m[2]!.replace(/\\/g, " ").replace(/ /g, " ");
    const addr = body.match(/(\d+[^,\n]*,\s*[^,\n]+,\s*[A-Z]{2}\s*\d{5})/)?.[1];
    if (!addr) continue;
    const sqftRaw = body.match(/([\d.,]+)(k)?\s*sqft/i);
    p.comps.push(clean({
      ...splitAddr(addr.trim()),
      status: /Closed|Sold/i.test(body) ? ("sold" as const) : ("active" as const),
      price: money(m[1])!,
      beds: numOf(body.match(/(\d+)\s*bd/)?.[1]),
      baths: numOf(body.match(/([\d.]+)\s*ba/)?.[1]),
      sqft: sqftRaw ? Math.round(Number(sqftRaw[1]!.replace(/,/g, "")) * (sqftRaw[2] ? 1000 : 1)) : undefined,
      url: m[3],
      photoUrl: body.match(/\((https:\/\/photos\.zillowstatic\.com\/fp\/[^)\s]+)\)/)?.[1],
      mlsNumber: body.match(/MLS ID #(\w+)/)?.[1],
    }));
    if (p.comps.length >= 10) break;
  }
  const score = (name: string) => numOf(flat.match(new RegExp(`${name} Score®?\\s*\\[?(\\d{1,3})`))?.[1]);
  p.scores = clean({ walk: score("Walk"), transit: score("Transit"), bike: score("Bike") });
  p.floodZone = text(flat.match(/In FEMA Zone ([^\n,]{1,60})/)?.[1], 80);
  const schoolBlock = flat.slice(flat.indexOf("Nearby schools"), flat.indexOf("Nearby schools") + 1500);
  for (const m of schoolBlock.matchAll(/\n\s*([A-Z][^\n]{3,80}(?:School|Academy|Elementary|High|Middle)[^\n]{0,40})\s+Grades ([^\n•]+)•\s*([\d.]+) mi[a-z]*\s+(\d+)\/10/g)) {
    p.schools.push(clean({ name: text(m[1], 90)!, grades: text(m[2], 20), distanceMi: numOf(m[3]), rating: numOf(m[4]) }) as PortalSchool);
  }
  const photos = (prop.responsivePhotos as Json[] | undefined) ?? [];
  for (const ph of photos) {
    const jpegs = ((dig(ph, "mixedSources", "jpeg") as Json[] | undefined) ?? []).filter(j => numOf(j.width) && numOf(j.width)! <= 1024);
    const best = jpegs.sort((a, b) => numOf(b.width)! - numOf(a.width)!)[0];
    if (typeof best?.url === "string") p.photos.push(best.url);
  }
  p.description = text(prop.description, 2000);
  p.ok = !!(p.facts.listPrice || p.facts.sqft || p.estimates.length);
  p.listingUpdated = listingUpdatedFrom(markdown);
  return p;
}

// ---------- Redfin ----------

export function parseRedfin(markdown: string, html: string, url: string): PortalPage {
  const p = emptyPage("redfin", url);
  const md = markdown.replace(/ /g, " ");
  const head = md.slice(0, md.indexOf("## About this home") > 0 ? md.indexOf("## About this home") + 400 : 12000);
  const mls = md.match(/MLS Grid\s*#\s*(\d+)/)?.[1] ?? html.match(/MLS#\s*(\d{5,})/)?.[1];
  const views = md.match(/\*\*(\d+) days\*\* on Redfin • \*\*([\d,]+)\*\* views • \*\*([\d,]+)\*\* favorites/);
  p.facts = clean({
    listPrice: money(head.match(/\n\$([\d,]{5,})\n\nEst\./)?.[1]),
    status: text(head.match(/\n(Active|Contingent|Pending|Sold|Coming Soon|Off Market)[^\n]*\n\n\$/i)?.[1], 30),
    beds: numOf(head.match(/\n(\d+)\n\nbd/)?.[1]),
    baths: numOf(head.match(/\n([\d.]+) ba\n/)?.[1]),
    sqft: numOf(head.match(/\n([\d,]+)\n\nsq ft/)?.[1]),
    yearBuilt: numOf(md.match(/(\d{4})Year Built/)?.[1]),
    lotSqft: numOf(md.match(/([\d,]+) sq ftLot Size/)?.[1]),
    pricePerSqft: money(md.match(/\$([\d,]+)Price\/Sq\.Ft\./)?.[1]),
    propertyType: text(md.match(/\n([A-Za-z -]+)Property Type/)?.[1], 40),
    garageSpaces: numOf(md.match(/(\d+) garage spacesParking/)?.[1]),
    mlsNumber: mls,
    daysOnSite: numOf(views?.[1]),
    views: numOf(views?.[2]),
    saves: numOf(views?.[3]),
  });
  const est = md.match(/## Redfin Estimate for[^\n]*\n\n\$([\d,]+)/);
  if (est) p.estimates.push({ label: "Redfin Estimate", value: money(est[1])! });
  p.market = clean({
    daysOnMarket: numOf(md.match(/DAYS ON MARKET\s+(\d+) days/)?.[1]),
    avgDaysToPending: numOf(md.match(/goes pending in (\d+) days/)?.[1]),
    saleToListPct: numOf(md.match(/SALE-TO-LIST\s+([\d.]+)%/)?.[1]),
    strongOffer: money(md.match(/\$([\d.]+K) and above/)?.[1]),
    strongOfferChance: text(md.match(/\$[\d.]+K and above\s+([^\n]{0,40}chance[^\n]{0,20})/)?.[1], 60),
  });
  // Comparable sales behind the Redfin Estimate. Two layouts: a "Nearby comparable homes" list, or (in some
  // areas) cards right after "This home's estimate is …% … of N comparable homes."
  let cStart = md.indexOf("Nearby comparable homes");
  if (cStart < 0) cStart = md.search(/of \d+ comparable homes/);
  const cEnd = cStart < 0 ? -1 : md.indexOf("View comparables", cStart);
  const compBlock = cStart < 0 ? "" : md.slice(cStart, cEnd > 0 ? cEnd : cStart + 15000);
  for (const blk of compBlock.split(/\n- SOLD /).slice(1)) {
    const date = isoDate(blk.match(/^([A-Z]{3} \d{1,2}, \d{4})/)?.[1]);
    const link = blk.match(/\[([^\]]+\d{5})\]\((https:\/\/www\.redfin\.com\/[^)]+)\)/);
    const price = money(blk.match(/\$([\d,]+)Last sold price/)?.[1] ?? blk.match(/\n\$([\d,]{5,})\s*\n/)?.[1]);
    if (!link || !price) continue;
    const spec = blk.match(/(\d+) beds?([\d.]+) baths?([\d,—]+)\s*sq ft/);
    p.comps.push(clean({
      ...splitAddr(link[1]!),
      status: "sold" as const,
      price,
      soldDate: date,
      beds: numOf(spec?.[1]),
      baths: numOf(spec?.[2]),
      sqft: numOf(spec?.[3]),
      url: link[2],
      photoUrl: blk.match(/!\[[^\]]*\]\((https:\/\/ssl\.cdn-redfin\.com\/photo\/[^)\s]+\.jpg)\)/)?.[1],
    }));
  }
  // Sale history rows: date · event · price.
  const sh = md.slice(md.indexOf("## Sale and tax history"), md.indexOf("## Sale and tax history") + 6000);
  const saleEnd = sh.search(/\nYear\n/);
  for (const m of sh.slice(0, saleEnd > 0 ? saleEnd : undefined).matchAll(/\n([A-Z][a-z]{2} \d{1,2}, \d{4})\n\n([^\n]+)\n\n(\$[\d,]+|—)/g)) {
    p.history.push(clean({ date: isoDate(m[1])!, event: text(m[2], 60)!, price: money(m[3]) }));
  }
  for (const m of sh.matchAll(/\n(\d{4})\n\n\$([\d,]+)\([^)]*\)\n\n\$[\d,]+ \+ \$[\d,]+\n\n\$([\d,]+)/g)) {
    p.taxes.push(clean({ year: Number(m[1]), tax: money(m[2]), assessed: money(m[3]) }));
    if (p.taxes.length >= 30) break;
  }
  const ll = (label: string) => numOf(md.match(new RegExp(`([\\d.]+)/10\\n\\n${label}`, "i"))?.[1]);
  p.scores = clean({
    walk: ll("Very walkable|Walkable|Somewhat walkable|Car-dependent") ? Math.round(ll("Very walkable|Walkable|Somewhat walkable|Car-dependent")! * 10) : undefined,
    transit: ll("Good transit|Excellent transit|Some transit|Minimal transit") ? Math.round(ll("Good transit|Excellent transit|Some transit|Minimal transit")! * 10) : undefined,
    bike: ll("Bikeable|Very bikeable|Somewhat bikeable") ? Math.round(ll("Bikeable|Very bikeable|Somewhat bikeable")! * 10) : undefined,
    flood: numOf(md.match(/(\d+)\/10 Flood Factor/)?.[1]),
    fire: numOf(md.match(/(\d+)\/10 Fire Factor/)?.[1]),
    heat: numOf(md.match(/(\d+)\/10 Heat Factor/)?.[1]),
    wind: numOf(md.match(/(\d+)\/10 Wind Factor/)?.[1]),
    air: numOf(md.match(/(\d+)\/10 Air Factor/)?.[1]),
  });
  if (mls) {
    const re = new RegExp(`https://ssl\\.cdn-redfin\\.com/photo/\\d+/bigphoto/\\d+/${mls}_[\\d_]+\\.jpg`, "g");
    p.photos = [...new Set(html.match(re) ?? [])].sort((a, b) => photoIndex(a) - photoIndex(b));
  }
  p.description = text(md.match(/## About this home\n\n([^\n]+)/)?.[1], 2000);
  p.ok = !!(p.facts.listPrice || p.facts.sqft || p.estimates.length);
  p.listingUpdated = listingUpdatedFrom(md);
  return p;
}
const photoIndex = (u: string) => Number(u.match(/_(\d+)(?:_\d+)?\.jpg$/)?.[1] ?? 0);

// ---------- Realtor.com ----------

export function parseRealtor(markdown: string, html: string, url: string): PortalPage {
  const p = emptyPage("realtor", url);
  const pd = (dig(nextData(html), "props", "pageProps", "initialReduxState", "propertyDetails") as Json) ?? {};
  const desc = (pd.description as Json) ?? {};
  const details = ((pd.details as Json[]) ?? []).flatMap(c => ((c.text as unknown[]) ?? []).map(t => String(t)));
  const detail = (label: string) => details.find(t => t.toLowerCase().startsWith(`${label.toLowerCase()}:`))?.split(":").slice(1).join(":").trim();
  const coord = (dig(pd, "location", "address", "coordinate") as Json) ?? {};
  const flat = markdown.replace(/\\\|/g, "|").replace(/\s+/g, " ");
  const vs = flat.match(/(\d[\d,]*) days on Realtor\.com \| (\d[\d,]*) views \|\s*(\d[\d,]*) saves/);
  const halfBaths = numOf(desc.baths_half) ?? 0;
  p.facts = clean({
    listPrice: numOf(pd.list_price),
    status: (dig(pd, "flags", "is_contingent") ? "Contingent" : text(pd.status, 30)),
    beds: numOf(desc.beds),
    baths: numOf(desc.baths_full) !== undefined ? numOf(desc.baths_full)! + halfBaths / 2 : numOf(desc.baths_consolidated),
    sqft: numOf(desc.sqft),
    lotSqft: numOf(desc.lot_sqft),
    yearBuilt: numOf(desc.year_built) ?? numOf(detail("Year Built")),
    propertyType: text(desc.type, 40),
    stories: numOf(detail("Levels or Stories")?.match(/[\d.]+/)?.[0]) ?? numOf(desc.stories),
    garageSpaces: numOf(desc.garage) ?? numOf(detail("Garage Spaces")),
    heating: text(detail("Heating Features"), 60),
    cooling: text(detail("Cooling Features"), 60),
    basement: text(detail("Basement Features"), 60),
    construction: text(detail("Construction Materials"), 60),
    annualTax: numOf(detail("Annual Tax Amount")),
    pricePerSqft: numOf(pd.price_per_sqft),
    mlsNumber: text(detail("Source Property ID") ?? dig(pd, "source", "listing_id"), 30),
    listDate: isoDate(text(pd.list_date)),
    daysOnSite: numOf(vs?.[1]),
    views: numOf(vs?.[2]),
    saves: numOf(vs?.[3]),
    lat: numOf(coord.lat),
    lng: numOf(coord.lon),
  });
  const values = ((dig(pd, "estimates", "current_values") as Json[]) ?? []).map(v => numOf(v.estimate)).filter((v): v is number => !!v);
  const best = ((dig(pd, "estimates", "current_values") as Json[]) ?? []).find(v => v.isbest_homevalue);
  if (values.length) {
    const top = numOf(best?.estimate) ?? values[0]!;
    p.estimates.push({ label: "Realtor.com estimate", value: top, low: Math.min(...values), high: Math.max(...values) });
  }
  const sold = numOf(pd.last_sold_price);
  if (sold && typeof pd.last_sold_date === "string") p.history.push({ date: isoDate(pd.last_sold_date)!, event: "Sold", price: sold });
  if (p.facts.listDate && p.facts.listPrice) p.history.unshift({ date: p.facts.listDate, event: "Listed for sale", price: p.facts.listPrice });
  const gallery = ((pd.augmented_gallery as Json[]) ?? []).flatMap(g => ((g.photos as Json[]) ?? []).map(ph => String(ph.href ?? "")));
  const plain = ((pd.photos as Json[]) ?? []).map(ph => String(ph.href ?? ""));
  // "…l-m1938765500s.jpg" (small) → "…l-m1938765500rd-w960_h720.jpg" (large).
  p.photos = [...new Set([...gallery, ...plain].filter(u => /^https:\/\/ap\.rdcpix\.com\//.test(u)).map(u => u.replace(/s\.jpg$/, "rd-w960_h720.jpg")))];
  p.description = text(desc.text, 2000);
  p.ok = !!(p.facts.listPrice || p.facts.sqft || p.estimates.length);
  // "Recently Sold Homes Near …" cards (no sale dates on Realtor.com; Cook County dates them when it can).
  const rs = markdown.indexOf("## Recently Sold Homes Near");
  if (rs >= 0) {
    const end = markdown.indexOf("\n## ", rs + 10);
    const block = markdown.slice(rs, end > 0 ? end : rs + 20000);
    for (const card of block.split(/\n\[Property detail for /).slice(1)) {
      const link = card.match(/^[^\]]+\]\((https:\/\/www\.realtor\.com\/realestateandhomes-detail\/[^)]+)\)/);
      const price = money(card.match(/\nSold\s*\n\$([\d,]+)/)?.[1]);
      const street = card.match(/\n(\d+[^\n]+)\n+([^\n,]+),\s*([A-Z]{2})\s*(\d{5})/);
      if (!link || !price || !street) continue;
      p.comps.push(clean({
        address: street[1]!.trim(), city: street[2]!.trim(), state: street[3], zip: street[4],
        status: "sold" as const,
        price,
        beds: numOf(card.match(/- ([\d.]+)\s*bed/)?.[1]),
        baths: numOf(card.match(/- ([\d.]+)\s*bath/)?.[1]),
        sqft: numOf(card.match(/- ([\d,]+)\s*sqft(?! lot)/)?.[1]),
        url: link[1],
        photoUrl: block.match(new RegExp(`!\\[${street[1]!.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\]]*\\]\\((https://ap\\.rdcpix\\.com/[^)\\s]+)\\)`))?.[1],
      }));
      if (p.comps.length >= 10) break;
    }
  }
  const lu = dig(pd, "source", "last_update_date") ?? pd.last_update_date;
  p.listingUpdated = updatedText(typeof lu === "string" ? lu : undefined) ?? listingUpdatedFrom(markdown);
  return p;
}

/** The home isn't for sale now (Zillow "OTHER", Redfin "Off market", sold/closed on any site). */
export const isOffMarket = (status?: string) => !!status && /^(other|off[\s_-]*market|sold|recently[\s_-]*sold|closed)$/i.test(status.trim());

/** Off-market pages put the site's estimate (Zestimate, Redfin Estimate) or an old asking price where the price
 *  goes, so it is not kept as a list price; the listing history still carries every past asking price. */
const withoutStalePrice = (parse: typeof parseZillow): typeof parseZillow => (markdown, html, url) => {
  const p = parse(markdown, html, url);
  if (isOffMarket(p.facts.status)) delete p.facts.listPrice;
  return p;
};

export const PARSERS = { zillow: withoutStalePrice(parseZillow), redfin: withoutStalePrice(parseRedfin), realtor: withoutStalePrice(parseRealtor) } as const;
