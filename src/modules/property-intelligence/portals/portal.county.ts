// Free public-record lookups that complete the portal data (no Firecrawl credits):
//   - the subject's building record (Cook County Assessor improvement characteristics, by PIN)
//   - a comparable's recorded sale (Cook County parcel addresses → parcel sales), which dates the sales
//     Zillow shows without a date
//   - a comparable's location (U.S. Census geocoder), for its distance to the subject
import type { CountyBuilding } from "./portal.types.js";

const COOK = "https://datacatalog.cookcountyil.gov/resource";
const quote = (v: string) => `'${v.replace(/'/g, "''")}'`;

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const r = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
const cook = async (dataset: string, params: Record<string, string>, signal: AbortSignal) =>
  (await getJson(`${COOK}/${dataset}.json?${new URLSearchParams(params)}`, signal)) as Record<string, string | undefined>[];
const n = (v: string | undefined) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

/** Cook County building characteristics for a PIN (latest year). */
export async function cookBuilding(pin: string, signal: AbortSignal): Promise<CountyBuilding | undefined> {
  const digits = pin.replace(/\D/g, "");
  if (digits.length < 10) return undefined;
  const [c] = await cook("x54s-btds", { $where: `pin=${quote(digits.padEnd(14, "0"))}`, $order: "year DESC", $limit: "1" }, signal);
  if (!c) return undefined;
  return Object.fromEntries(
    Object.entries({
      yearBuilt: n(c.char_yrblt),
      sqft: n(c.char_bldg_sf),
      lotSqft: n(c.char_land_sf),
      beds: n(c.char_beds),
      rooms: n(c.char_rooms),
      fullBaths: n(c.char_fbath),
      halfBaths: n(c.char_hbath),
      stories: c.char_type_resd,
      basement: [c.char_bsmt, c.char_bsmt_fin].filter(Boolean).join(", "),
      cooling: c.char_air,
      heating: c.char_heat,
      garage: [c.char_gar1_size, c.char_gar1_att === "Yes" ? "attached" : c.char_gar1_att === "No" ? "detached" : ""].filter(Boolean).join(", "),
      exterior: c.char_ext_wall,
      condition: c.char_repair_cnd,
      quality: c.char_cnst_qlty,
      taxYear: n(c.year),
    }).filter(([, v]) => v !== undefined && v !== ""),
  ) as CountyBuilding;
}

/** "1114 N Waller Ave" → "1114 N WALLER AVE" (the Assessor's address style). */
const assessorStreet = (s: string) =>
  s.toUpperCase().replace(/[.,]/g, " ").replace(/\s*#.*$/, "").replace(/\b(UNIT|APT)\b.*$/, "").replace(/\bNORTH\b/, "N").replace(/\bSOUTH\b/, "S").replace(/\bEAST\b/, "E").replace(/\bWEST\b/, "W").replace(/\s+/g, " ").trim();

/** Latest recorded sale ($10k+) at an address in Cook County. */
export async function cookSale(street: string, zip: string | undefined, signal: AbortSignal): Promise<{ pin: string; date: string; price: number } | undefined> {
  const st = assessorStreet(street);
  if (!/^\d+ /.test(st)) return undefined;
  const where = [`prop_address_full=${quote(st)}`, zip ? `prop_address_zipcode_1=${quote(zip.slice(0, 5))}` : ""].filter(Boolean).join(" AND ");
  const [parcel] = await cook("3723-97qp", { $select: "pin", $where: where, $order: "year DESC", $limit: "1" }, signal);
  if (!parcel?.pin) return undefined;
  const [sale] = await cook("wvhk-k5uv", { $select: "sale_date,sale_price", $where: `pin=${quote(parcel.pin)} AND sale_filter_less_than_10k=false`, $order: "sale_date DESC", $limit: "1" }, signal);
  const price = n(sale?.sale_price);
  if (!sale?.sale_date || !price) return undefined;
  return { pin: parcel.pin, date: sale.sale_date.slice(0, 10), price };
}

/** Street address → coordinates (U.S. Census geocoder; free, no key). */
export async function geocode(oneLine: string, signal: AbortSignal): Promise<{ lat: number; lng: number } | undefined> {
  const q = new URLSearchParams({ address: oneLine, benchmark: "Public_AR_Current", format: "json" });
  const j = (await getJson(`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?${q}`, signal)) as {
    result?: { addressMatches?: { coordinates?: { x?: number; y?: number } }[] };
  };
  const c = j.result?.addressMatches?.[0]?.coordinates;
  return c && typeof c.x === "number" && typeof c.y === "number" ? { lat: c.y, lng: c.x } : undefined;
}
