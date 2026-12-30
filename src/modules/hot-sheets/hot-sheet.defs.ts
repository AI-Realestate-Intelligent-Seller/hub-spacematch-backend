// Hot sheet rules: MLS records → yesterday's changes, and which buyers fit them. Pure functions.
import type { MlsRecord } from "../../integrations/mls-grid/mls-grid.client.js";
import { areaLabel, areasForCode, isIllinoisZip } from "../../shared/market-defs.js";
import { type Buyer, norm, usableBuyer } from "../daily-clients/daily-client.defs.js";

export type HotKind = "new" | "price" | "back" | "off";
export type HotRow = {
  key: string; mls: string; kind: HotKind; status: string; changedAt: number; areas: string[];
  street: string; city?: string; state?: string; zip?: string; neighborhood?: string;
  price: number; oldPrice?: number; beds?: number; baths?: number; sqft?: number; dom?: number; propertyType?: string;
};
export type Window = { start: number; end: number };

/** Without these the sheet would be silently wrong, so a feed that never sends one of them stops the pull. */
export const NEEDED_FIELDS = ["ListingId", "StandardStatus", "ListPrice", "StatusChangeTimestamp", "PriceChangeTimestamp", "OriginalEntryTimestamp", "MLSAreaMajor", "PostalCode"] as const;

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "") || undefined;
const num = (v: unknown) => (v !== null && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : undefined);
const time = (v: unknown) => (typeof v === "string" ? Date.parse(v) : Number.NaN);

function homeType(r: MlsRecord): string | undefined {
  const t = [r.PropertySubType, r.StructureType].flat().join(" ").toLowerCase();
  if (/condo/.test(t)) return "Condo";
  if (/town ?ho/.test(t)) return "Townhouse";
  return /detached|single family/.test(t) ? "Single Family Home" : undefined; // never guessed
}

/** One MLS record → its changes inside the window. `zips`: the ZIPs agents picked. */
export function eventsOf(r: MlsRecord, w: Window, zips: ReadonlySet<string>): HotRow[] {
  const mls = str(r.ListingId)?.replace(/^MRD/i, "");
  const price = num(r.ListPrice);
  const status = norm(str(r.StandardStatus)?.replace(/([a-z])([A-Z])/g, "$1 $2"));
  const mlsStatus = str(r.MlsStatus) ?? "";
  const street = str(r.UnparsedAddress)?.split(",")[0]?.trim()
    || [r.StreetNumber, r.StreetDirPrefix, r.StreetName, r.StreetSuffix, str(r.UnitNumber) && `Unit ${str(r.UnitNumber)}`].map(str).filter(Boolean).join(" ");
  if (!mls || !price || !street || /private/i.test(mlsStatus)) return [];
  const [, code = "", place] = str(r.MLSAreaMajor)?.match(/^(\d+)(?:\s*-\s*(.+))?/) ?? [];
  const zip = str(r.PostalCode)?.match(/^\d{5}/)?.[0];
  const areas = [...areasForCode(code), ...(zip && zips.has(zip) ? [zip] : [])];
  if (!areas.length) return [];

  const inside = (v: unknown) => { const t = time(v); return t >= w.start && t < w.end ? t : undefined; };
  const forSale = status === "active";
  const changed = inside(r.StatusChangeTimestamp);
  const events: { kind: HotKind; at: number; oldPrice?: number }[] = [];
  const entered = inside(r.OriginalEntryTimestamp);
  if (forSale && entered) events.push({ kind: "new", at: entered });
  else if (forSale && changed && /back on|re-?activ/i.test(mlsStatus)) events.push({ kind: "back", at: changed });
  if (changed && /^(cancell?ed|expired|withdrawn)$/.test(status)) events.push({ kind: "off", at: changed });
  const repriced = inside(r.PriceChangeTimestamp);
  const oldPrice = num(r.PreviousListPrice);
  if (forSale && repriced && oldPrice !== price) events.push({ kind: "price", at: repriced, oldPrice: oldPrice || undefined });

  const full = num(r.BathroomsFull);
  return events.map(e => ({
    key: `${mls}:${e.kind}:${e.at}`, mls, kind: e.kind, status: mlsStatus || str(r.StandardStatus) || "", changedAt: e.at, areas,
    street, city: str(r.City), state: str(r.StateOrProvince)?.toUpperCase(), zip, neighborhood: place?.trim(), price, oldPrice: e.oldPrice,
    beds: num(r.BedroomsTotal), baths: full === undefined ? num(r.BathroomsTotalInteger) : full + (num(r.BathroomsHalf) ?? 0) / 2,
    sqft: num(r.LivingArea) || undefined, dom: num(r.DaysOnMarket), propertyType: homeType(r),
  }));
}

export const rowsFor = (rows: HotRow[], areas: string[]) => rows.filter(r => r.areas.some(a => areas.includes(a)));

/** A new listing or a price cut that meets everything the buyer saved. A detail the MLS left out never counts as a match. */
export function fitsBuyer(b: Buyer, r: HotRow): boolean {
  if (!usableBuyer(b) || !(r.kind === "new" || (r.kind === "price" && !!r.oldPrice && r.price < r.oldPrice))) return false;
  if ((b.min && r.price < b.min) || (b.max && r.price > b.max)) return false;
  if ((b.beds && !(r.beds !== undefined && r.beds >= b.beds)) || (b.baths && !(r.baths !== undefined && r.baths >= b.baths))) return false;
  if (b.types.length && !(r.propertyType && b.types.some(t => norm(t) === norm(r.propertyType)))) return false;
  const city = norm(r.city);
  const neighborhoods = [r.neighborhood, ...r.areas.filter(a => a !== "chicago" && !isIllinoisZip(a)).map(a => areaLabel(a).replace(/ \(.*$/, ""))].map(norm);
  // The most exact place they saved decides: a buyer who wants one ZIP is never offered the rest of the city.
  return b.locations.some(x => {
    if (x.state && !["il", "illinois"].includes(norm(x.state))) return false;
    if (x.zip) return r.zip === x.zip;
    if (x.city && norm(x.city) !== city) return false;
    return x.neighborhood ? neighborhoods.includes(norm(x.neighborhood)) : !!x.city;
  });
}

export function buyerText(b: Buyer, r: HotRow): string {
  const price = r.price.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  return `Hi ${b.name.split(" ")[0]}, ${[r.street, r.city].filter(Boolean).join(", ")} ${r.kind === "price" ? "has a new lower price" : "just came on the market"} at ${price}. It looks like a fit for what you want. Want me to check if it's still available and set up a look?`;
}
