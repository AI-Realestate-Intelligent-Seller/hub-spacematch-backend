// Pure (tested): public-record parcels → the owner list an agent ordered. No network, no database.
// Replaces what Viktor got from Realist (MLS): owner-occupied, owned N+ years, no company owners, ranked.
// Our own "likely to sell" score stands in for Realist's Sell Score (see score()).
import type { Building, OrderFilters } from "./seller-list.model.js";

/** One parcel from the county records, joined across datasets. */
export type Parcel = {
  pin: string;
  cls: string; // assessor class, e.g. "203" (house), "299" (condo)
  propAddress: string;
  propCity: string;
  propZip: string;
  ownerName: string;
  mailAddress: string;
  mailCity: string;
  mailState: string;
  mailZip: string;
  marketValue?: number; // assessed value × 10 (residential), dollars
  lastSaleDate?: string; // YYYY-MM-DD, latest sale of $10k+ (records start in 1999)
  lastSalePrice?: number;
};

export type HomeType = "house" | "condo";
export type Design = "launch" | "value" | "market";
export type ListedHome = Parcel & { homeType: HomeType; yearsOwned: number; score: number; design: Design };

// Cook County classes. Houses: one-story to two-story residences, townhouse-style singles, 2–6 flats.
const HOUSE = new Set(["202", "203", "204", "205", "206", "207", "208", "209", "210", "211", "212", "234", "278"]);
// Condominium units and individually owned townhomes / row houses.
const CONDO = new Set(["299", "295"]);
export const RESIDENTIAL_CLASSES = [...HOUSE, ...CONDO];
export const homeTypeOf = (cls: string): HomeType | null => (HOUSE.has(cls) ? "house" : CONDO.has(cls) ? "condo" : null);

const COMPANY =
  /\b(LLC|L L C|INC|CORP|CORPORATION|COMPANY|CO|LP|LLP|LTD|BANK|MORTGAGE|FUND|PARTNERS|PARTNERSHIP|HOLDINGS?|PROPERTIES|PROPERTY|INVESTMENTS?|INVESTORS?|REALTY|MANAGEMENT|MGMT|ASSN|ASSOC|ASSOCIATION|CHURCH|CITY OF|VILLAGE OF|COUNTY|HOUSING|AUTHORITY|DEVELOPMENT|GROUP|ENTERPRISES?|SERVICES|CONDOMINIUM|CONDO|HOA|UNIVERSITY|SCHOOL|FEDERAL|NATIONAL|FANNIE|FREDDIE|HUD)\b/;
const TRUST = /\b(TRUST|TRST|TR|TRUSTEE|TRUSTEES|ESTATE|EST OF|DECLARATION|LIVING)\b/;
const NO_NAME = /^(TAXPAYER|CURRENT OWNER|OCCUPANT|RESIDENT|UNKNOWN|OWNER)\b/;

/** Who owns it, from the owner name: a person, a company, a trust/estate, or no usable name. */
export function ownerKind(name: string): "person" | "company" | "trust" | "none" {
  const n = name.toUpperCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  if (!n || NO_NAME.test(n)) return "none";
  if (COMPANY.test(n)) return "company";
  if (TRUST.test(n)) return "trust";
  return "person";
}

const DIRS: Record<string, string> = { NORTH: "N", SOUTH: "S", EAST: "E", WEST: "W" };
const UNIT = /\b(UNIT|APT|APARTMENT|STE|SUITE|#)\b.*$/;

/** "2916 West Jerome St, Unit 2" → { num: "2916", name: "JEROME" }: house number and the street's main word. */
export function streetKey(address: string): { num: string; name: string } | null {
  const t = address.toUpperCase().replace(/[.,#]/g, " ").replace(UNIT, " ").replace(/\s+/g, " ").trim().split(" ");
  const num = t[0]?.match(/^\d+[A-Z]?$/) ? t[0].replace(/[A-Z]$/, "") : "";
  if (!num) return null;
  let i = 1;
  if (t[i] && (DIRS[t[i]!] || /^[NSEW]$/.test(t[i]!))) i++;
  const name = t[i];
  return name ? { num, name } : null;
}

const sameStreet = (a: string, b: string) => {
  const x = streetKey(a);
  const y = streetKey(b);
  return !!x && !!y && x.num === y.num && x.name === y.name;
};

/** The owner gets their mail at the property itself (same number and street, same ZIP when the record has one). */
export function ownerOccupied(p: Pick<Parcel, "propAddress" | "mailAddress" | "propZip" | "mailZip">): boolean {
  if (!sameStreet(p.propAddress, p.mailAddress)) return false;
  return !p.mailZip || !p.propZip || p.mailZip.slice(0, 5) === p.propZip.slice(0, 5);
}

/** Whole years since the last sale; no sale on record (records start in 1999) = owned since before then. */
export function yearsOwned(lastSaleDate: string | undefined, now: Date): number {
  if (!lastSaleDate) return now.getUTCFullYear() - 1998;
  const t = Date.parse(lastSaleDate);
  return Number.isFinite(t) ? Math.max(0, Math.floor((now.getTime() - t) / (365.25 * 864e5))) : now.getUTCFullYear() - 1998;
}

/**
 * "Likely to sell" score, 0–100 (our stand-in for Realist's Sell Score):
 *   tenure up to 60: years owned, full marks at 20+ years (long-time owners move more often than recent buyers)
 *   equity up to 40: today's value ÷ what they paid; full marks at 2× (no sale on record = bought before 1999 = full)
 * Home value is left out on purpose: even as a tie-breaker it put only the priciest houses at the top
 * (many long-time owners tie), so every card became the high-value one. Ties use a neutral order (tieOrder).
 */
export function score(h: { yearsOwned: number; marketValue?: number; lastSalePrice?: number }): number {
  const tenure = Math.min(1, h.yearsOwned / 20) * 60;
  const gain = h.lastSalePrice && h.marketValue ? Math.min(1, Math.max(0, h.marketValue / h.lastSalePrice - 1)) : h.lastSalePrice ? 0.5 : 1;
  return Math.round(tenure + gain * 40);
}

/** Stable, neutral order for equal scores (a hash of the PIN, so ties aren't grouped by block or by price). */
export function tieOrder(pin: string): number {
  let h = 2166136261;
  for (let i = 0; i < pin.length; i++) h = Math.imul(h ^ pin.charCodeAt(i), 16777619);
  return h >>> 0;
}

// Condo parking spaces and storage lockers are class 299 too; a unit worth under this is not a home.
const MIN_CONDO_VALUE = 40_000;

export type SelectInput = {
  parcels: Parcel[];
  filters: OrderFilters;
  zips: string[];
  buildings?: Building[];
  /** street keys + ZIP of homes on the market in the Hub ("2916|JEROME|60645"): left off the list. */
  onMarket?: Set<string>;
  now?: Date;
};

export type ZipSummary = { zip: string; city: string; clean: number; inList: number; houses: number; condos: number; triedToSell: number; designs: Record<string, number> };
export type SelectResult = {
  homes: ListedHome[];
  summary: { total: number; designs: Record<string, number>; zips: ZipSummary[]; buildings?: { address: string; zip: string; inList: number; clean: number }[] };
};

export const marketKey = (address: string, zip: string) => {
  const k = streetKey(address);
  return k ? `${k.num}|${k.name}|${zip.slice(0, 5)}` : "";
};

/** Filters, ranks and trims the parcels into the ordered list, with a suggested postcard for each home. */
export function selectList(input: SelectInput): SelectResult {
  const now = input.now ?? new Date();
  const f = input.filters;
  const byBuilding = !!input.buildings?.length;
  const bKeys = new Map((input.buildings ?? []).map(b => [marketKey(b.address, b.zip), b]));
  const seenOwners = new Set<string>();
  const clean: (Parcel & { homeType: HomeType; yearsOwned: number })[] = [];
  for (const p of input.parcels) {
    const homeType = homeTypeOf(p.cls);
    if (!homeType) continue;
    if (byBuilding && !bKeys.has(marketKey(p.propAddress, p.propZip))) continue;
    if (!byBuilding && f.types === "sfr" && homeType !== "house") continue;
    if ((byBuilding || f.types === "condo") && homeType !== "condo") continue;
    if (homeType === "condo" && p.marketValue !== undefined && p.marketValue < MIN_CONDO_VALUE) continue;
    const kind = ownerKind(p.ownerName);
    if (kind === "none" || kind === "company" || (kind === "trust" && f.skipTrusts)) continue;
    if (!ownerOccupied(p)) continue;
    if (input.onMarket?.has(marketKey(p.propAddress, p.propZip))) continue;
    const years = yearsOwned(p.lastSaleDate, now);
    if (years < f.years) continue;
    const owner = `${p.ownerName.toUpperCase().replace(/\s+/g, " ").trim()}|${p.mailAddress.toUpperCase().replace(/\s+/g, " ").trim()}`;
    if (seenOwners.has(owner)) continue; // one card per owner
    seenOwners.add(owner);
    clean.push({ ...p, homeType, yearsOwned: years });
  }

  const homes: ListedHome[] = [];
  const zipSummaries: ZipSummary[] = [];
  for (const zip of input.zips) {
    const inZip = clean.filter(p => p.propZip.slice(0, 5) === zip);
    const houseValues = inZip.filter(p => p.homeType === "house").map(p => p.marketValue ?? 0).sort((a, b) => a - b);
    const topQuarter = houseValues.length ? houseValues[Math.floor(houseValues.length * 0.75)]! : Number.POSITIVE_INFINITY;
    const ranked: ListedHome[] = inZip
      .map(p => ({
        ...p,
        score: score(p),
        design: (p.homeType === "condo" ? "market" : (p.marketValue ?? 0) >= topQuarter ? "launch" : "value") as Design,
      }))
      .sort((a, b) => b.score - a.score || b.yearsOwned - a.yearsOwned || tieOrder(a.pin) - tieOrder(b.pin));
    const top = byBuilding ? 0 : f.top;
    let picked: ListedHome[];
    if (!top) picked = ranked;
    else if (f.types === "half") {
      // Half houses, half condos; a ZIP short on one type fills up from the other.
      const houses = ranked.filter(h => h.homeType === "house");
      const condos = ranked.filter(h => h.homeType === "condo");
      const half = Math.ceil(top / 2);
      const h1 = houses.slice(0, Math.max(half, top - condos.length));
      const c1 = condos.slice(0, top - h1.length);
      picked = [...h1, ...c1].sort((a, b) => b.score - a.score);
    } else picked = ranked.slice(0, top);
    homes.push(...picked);
    const designs: Record<string, number> = {};
    for (const h of picked) designs[h.design] = (designs[h.design] ?? 0) + 1;
    zipSummaries.push({
      zip,
      city: inZip[0]?.propCity ?? "",
      clean: inZip.length,
      inList: picked.length,
      houses: picked.filter(h => h.homeType === "house").length,
      condos: picked.filter(h => h.homeType === "condo").length,
      triedToSell: 0, // needs MLS history; public records don't show past listings
      designs,
    });
  }
  const designs: Record<string, number> = {};
  for (const h of homes) designs[h.design] = (designs[h.design] ?? 0) + 1;
  return {
    homes,
    summary: {
      total: homes.length,
      designs,
      zips: zipSummaries,
      ...(byBuilding
        ? {
            buildings: (input.buildings ?? []).map(b => {
              const key = marketKey(b.address, b.zip);
              const n = homes.filter(h => marketKey(h.propAddress, h.propZip) === key).length;
              return { address: b.address, zip: b.zip, inList: n, clean: n };
            }),
          }
        : {}),
    },
  };
}

// ---------- Files ----------

const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: unknown[][]) => `${rows.map(r => r.map(csvCell).join(",")).join("\r\n")}\r\n`;

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());

/** Every column, ranked; opens in Excel. */
export function detailsCsv(homes: ListedHome[]): string {
  return toCsv([
    ["Rank", "Score", "Owner", "Property address", "City", "ZIP", "Mailing address", "Mailing city", "Mailing state", "Mailing ZIP", "Home type", "Years owned", "Last sale date", "Last sale price", "Est. market value", "Suggested postcard", "PIN"],
    ...homes.map((h, i) => [
      i + 1, h.score, titleCase(h.ownerName), titleCase(h.propAddress), titleCase(h.propCity), h.propZip, titleCase(h.mailAddress), titleCase(h.mailCity), h.mailState, h.mailZip,
      h.homeType === "house" ? "House" : "Condo / townhome", h.yearsOwned, h.lastSaleDate ?? "before 1999", h.lastSalePrice ?? "", h.marketValue ?? "", h.design, h.pin,
    ]),
  ]);
}

/** Name + mailing address + design, the columns a mail house (Wise Pelican, Lob) imports. */
export function mailingCsv(homes: ListedHome[]): string {
  return toCsv([
    ["Name", "Address", "City", "State", "Zip", "Design Id"],
    ...homes.map(h => [titleCase(h.ownerName), titleCase(h.mailAddress), titleCase(h.mailCity), h.mailState || "IL", h.mailZip.slice(0, 5), h.design]),
  ]);
}
