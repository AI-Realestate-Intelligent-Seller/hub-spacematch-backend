// Cook County Assessor open data (datacatalog.cookcountyil.gov, Socrata). Public records, no key needed;
// COOK_COUNTY_APP_TOKEN (free, from the portal) raises the rate limit. Four datasets, joined by PIN:
//   Parcel Universe  pabr-t5kh  PIN → class, ZIP (current year)
//   Parcel Addresses 3723-97qp  PIN → property address, owner name, owner mailing address (yearly)
//   Assessed Values  uzyt-m557  PIN → assessed value (residential ≈ 10% of market value)
//   Parcel Sales     wvhk-k5uv  PIN → sale dates and prices (1999 on)
import { config } from "../../../config/index.js";
import { logger } from "../../../utils/logger.js";
import { homeTypeOf, type Parcel, RESIDENTIAL_CLASSES } from "../seller-list.rank.js";

const BASE = "https://datacatalog.cookcountyil.gov/resource";
const PAGE = 50_000;
const PIN_BATCH = 150;
const CONCURRENCY = 4;

type Row = Record<string, string | undefined>;

async function soql(dataset: string, params: Record<string, string>, signal?: AbortSignal): Promise<Row[]> {
  const q = new URLSearchParams(params);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (config.sellerLists.cookAppToken) headers["X-App-Token"] = config.sellerLists.cookAppToken;
  for (let attempt = 1; ; attempt++) {
    const timeout = AbortSignal.timeout(90_000);
    const res = await fetch(`${BASE}/${dataset}.json?${q}`, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout }).catch(e => {
      if (signal?.aborted) throw e;
      return null;
    });
    if (res?.ok) return (await res.json()) as Row[];
    const busy = !res || res.status === 429 || res.status >= 500;
    if (!busy || attempt >= 4) throw new Error(`Cook County records answered ${res ? `HTTP ${res.status}` : "nothing"} (${dataset}).`);
    await new Promise(r => setTimeout(r, 1500 * attempt));
  }
}

/** All rows of a query, page by page. */
async function soqlAll(dataset: string, params: Record<string, string>, signal?: AbortSignal): Promise<Row[]> {
  const out: Row[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await soql(dataset, { ...params, $limit: String(PAGE), $offset: String(offset), $order: ":id" }, signal);
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** Runs `fn` over the PINs in batches, a few at a time. */
async function byPins<T>(pins: string[], fn: (batch: string[]) => Promise<T[]>): Promise<T[]> {
  const batches: string[][] = [];
  for (let i = 0; i < pins.length; i += PIN_BATCH) batches.push(pins.slice(i, i + PIN_BATCH));
  const out: T[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, batches.length) }, async () => {
      while (next < batches.length) out.push(...(await fn(batches[next++]!)));
    }),
  );
  return out;
}

const inList = (pins: string[]) => `pin in(${pins.map(p => `'${p.replace(/\D/g, "")}'`).join(",")})`;
const zipOk = (zip: string) => /^\d{5}$/.test(zip);

let latestYear: { at: number; year: string } | undefined;
async function addressYear(signal?: AbortSignal) {
  if (latestYear && Date.now() - latestYear.at < 6 * 3600_000) return latestYear.year;
  const [row] = await soql("3723-97qp", { $select: "max(year) as y" }, signal);
  latestYear = { at: Date.now(), year: row?.y ?? String(new Date().getFullYear()) };
  return latestYear.year;
}

const zipCache = new Map<string, boolean>();
/** True when the county has residential parcels in this ZIP (i.e. we can build a list for it). */
export async function coversZip(zip: string): Promise<boolean> {
  if (!zipOk(zip)) return false;
  const hit = zipCache.get(zip);
  if (hit !== undefined) return hit;
  const [row] = await soql("pabr-t5kh", { $select: "count(*) as n", $where: `zip_code='${zip}'` });
  const ok = Number(row?.n ?? 0) > 0;
  zipCache.set(zip, ok);
  return ok;
}

const ADDRESS_COLUMNS = "pin,prop_address_full,prop_address_city_name,prop_address_zipcode_1,owner_address_name,mail_address_full,mail_address_city_name,mail_address_state,mail_address_zipcode_1";
const toParcel = (a: Row, cls: string, zip: string): Parcel => ({
  pin: a.pin ?? "",
  cls,
  propAddress: a.prop_address_full ?? "",
  propCity: a.prop_address_city_name ?? "",
  propZip: (a.prop_address_zipcode_1 ?? zip).slice(0, 5),
  ownerName: a.owner_address_name ?? "",
  mailAddress: a.mail_address_full ?? "",
  mailCity: a.mail_address_city_name ?? "",
  mailState: a.mail_address_state ?? "",
  mailZip: (a.mail_address_zipcode_1 ?? "").slice(0, 5),
});

/** Residential parcels in these ZIPs with owner, mailing address, value and last sale. */
export async function fetchParcels(zips: string[], progress: (note: string) => Promise<void>, signal?: AbortSignal): Promise<Parcel[]> {
  const year = await addressYear(signal);
  const out: Parcel[] = [];
  for (const zip of zips.filter(zipOk)) {
    await progress(`Reading county records for ${zip}`);
    const classes = RESIDENTIAL_CLASSES.map(c => `'${c}'`).join(",");
    const [universe, addresses] = await Promise.all([
      soqlAll("pabr-t5kh", { $select: "pin,class", $where: `zip_code='${zip}' AND class in(${classes})` }, signal),
      soqlAll(
        "3723-97qp",
        {
          $select: ADDRESS_COLUMNS,
          $where: `year='${year}' AND prop_address_zipcode_1='${zip}'`,
        },
        signal,
      ),
    ]);
    const cls = new Map(universe.map(r => [r.pin ?? "", r.class ?? ""]));
    const parcels: Parcel[] = [];
    for (const a of addresses) {
      const c = cls.get(a.pin ?? "");
      if (!c || !a.pin) continue;
      parcels.push(toParcel(a, c, zip));
    }
    await progress(`Looking up values and sales for ${parcels.length.toLocaleString("en-US")} homes in ${zip}`);
    const pins = parcels.map(p => p.pin);
    const [values, sales] = await Promise.all([
      byPins(pins, b => soql("uzyt-m557", { $select: "pin,mailed_tot,certified_tot,board_tot", $where: `year='${year}' AND ${inList(b)}`, $limit: String(PAGE) }, signal)),
      byPins(pins, b =>
        soql("wvhk-k5uv", { $select: "pin,sale_date,sale_price", $where: `${inList(b)} AND sale_filter_less_than_10k=false`, $limit: String(PAGE) }, signal),
      ),
    ]);
    const value = new Map<string, number>();
    for (const v of values) {
      // Board of Review value when certified, else the assessor's certified, else the first-pass mailed value.
      const tot = [v.board_tot, v.certified_tot, v.mailed_tot].map(Number).find(n => Number.isFinite(n) && n > 0);
      if (v.pin && tot) value.set(v.pin, Math.round(tot * 10));
    }
    const lastSale = new Map<string, { date: string; price: number }>();
    for (const s of sales) {
      const date = (s.sale_date ?? "").slice(0, 10);
      if (!s.pin || !date) continue;
      const cur = lastSale.get(s.pin);
      if (!cur || date > cur.date) lastSale.set(s.pin, { date, price: Number(s.sale_price) || 0 });
    }
    for (const p of parcels) {
      const v = value.get(p.pin);
      const s = lastSale.get(p.pin);
      if (v) p.marketValue = v;
      if (s) {
        p.lastSaleDate = s.date;
        if (s.price) p.lastSalePrice = s.price;
      }
    }
    logger.info("seller list: county records", { zip, year, parcels: parcels.length, values: value.size, sales: lastSale.size });
    out.push(...parcels);
  }
  return out;
}

// ---------- Homes around a point (hand-deliver cards) ----------

/** Homes in a box around a point (`radius` miles each way). */
export async function parcelsNear(center: { lat: number; lng: number }, radius: number, condos: boolean, signal?: AbortSignal) {
  const dLat = radius / 69;
  const dLng = dLat / Math.cos((center.lat * Math.PI) / 180);
  const classes = RESIDENTIAL_CLASSES.filter(c => condos || homeTypeOf(c) === "house").map(c => `'${c}'`).join(",");
  const rows = await soqlAll("pabr-t5kh", {
    $select: "pin,class,lat,lon",
    $where: `lat between ${(center.lat - dLat).toFixed(6)} and ${(center.lat + dLat).toFixed(6)} AND lon between ${(center.lng - dLng).toFixed(6)} and ${(center.lng + dLng).toFixed(6)} AND class in(${classes})`,
  }, signal);
  return rows.flatMap(r => (r.pin && r.lat && r.lon ? [{ pin: r.pin, cls: r.class ?? "", lat: Number(r.lat), lng: Number(r.lon) }] : []));
}

/** Owner and address of these parcels, by PIN. */
export async function ownersOf(parcels: { pin: string; cls: string }[], signal?: AbortSignal): Promise<Map<string, Parcel>> {
  const year = await addressYear(signal);
  const cls = new Map(parcels.map(p => [p.pin, p.cls]));
  const rows = await byPins(parcels.map(p => p.pin), b => soql("3723-97qp", { $select: ADDRESS_COLUMNS, $where: `year='${year}' AND ${inList(b)}`, $limit: String(PAGE) }, signal));
  return new Map(rows.flatMap(a => (a.pin ? [[a.pin, toParcel(a, cls.get(a.pin) ?? "", "")] as const] : [])));
}
