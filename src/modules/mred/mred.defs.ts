// Pure helpers for the MRED connection: MLS numbers, agent IDs, date ranges, and MLS Grid records → what we keep/show.
import type { MlsRecord } from "../../integrations/mls-grid/mls-grid.client.js";
import type { NewMlsClosedSale } from "./mred.model.js";

export const NOT_CONNECTED = "MRED isn't connected yet. An admin adds the MRED access key in Admin panel › Settings › MRED MLS.";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

/** An MRED agent ID as we compare it: upper-case, no spaces, without MLS Grid's "MRD" prefix. "" = none. */
export const agentId = (v: unknown) => str(v).toUpperCase().replace(/\s+/g, "").replace(/^MRD/, "");

/** "MLS #11234567", "mrd11234567", "11234567" → "11234567"; null when it isn't an MLS number. */
export function mlsNumber(input: string): string | null {
  const s = input.trim().toUpperCase().replace(/^MLS\s*/, "").replace(/^(NO\.?|#)\s*/, "").replace(/^MRD/, "").replace(/[\s-]+/g, "");
  return /^\d{5,10}$/.test(s) ? s : null;
}

// ---------- date ranges ----------

export type Period = "career" | "12m" | "range";
const DAY = 86_400_000;
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** Inclusive close-date range. 12m = the last 12 months up to today (Chicago). */
export function periodRange(period: Period, today: string, from?: string, to?: string): { from: string | null; to: string | null } {
  if (period === "career") return { from: null, to: null };
  if (period === "12m") {
    const [y, m, d] = today.split("-").map(Number) as [number, number, number];
    const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate(); // Feb 29 → Feb 28 a year before
    const yearAgo = new Date(Date.UTC(y - 1, m - 1, Math.min(d, last), 12)).toISOString().slice(0, 10);
    return { from: shift(yearAgo, 1), to: today };
  }
  if (!from && !to) throw new Error("Give a start date, an end date, or both.");
  if (from && to && from > to) throw new Error("The start date is after the end date.");
  return { from: from ?? null, to: to ?? null };
}

// ---------- records ----------

const addressOf = (r: MlsRecord) =>
  str(r.UnparsedAddress) ||
  [r.StreetNumber, r.StreetDirPrefix, r.StreetName, r.StreetSuffix, r.StreetDirSuffix].map(str).filter(Boolean).join(" ") +
    (str(r.UnitNumber) ? ` #${str(r.UnitNumber)}` : "");

/** A closed sale to keep, or null (not closed, no close date, or MLS Grid says not to show it: delete it then). */
export function saleRow(r: MlsRecord): NewMlsClosedSale | null {
  const listingId = agentId(r.ListingId);
  const closeDate = str(r.CloseDate).slice(0, 10);
  const modified = Date.parse(str(r.ModificationTimestamp));
  if (!listingId || r.MlgCanView === false || str(r.StandardStatus) !== "Closed" || !/^\d{4}-\d{2}-\d{2}$/.test(closeDate) || Number.isNaN(modified)) return null;
  const price = num(r.ClosePrice);
  const id = (v: unknown) => agentId(v) || null;
  return {
    listingId, closeDate, closePrice: price === null ? null : Math.round(price),
    listAgentId: id(r.ListAgentMlsId), coListAgentId: id(r.CoListAgentMlsId), buyerAgentId: id(r.BuyerAgentMlsId), coBuyerAgentId: id(r.CoBuyerAgentMlsId),
    address: addressOf(r) || null, city: str(r.City) || null, zip: str(r.PostalCode) || null, propertyType: str(r.PropertyType) || null,
    modifiedAt: new Date(modified),
  };
}

const name = (...parts: unknown[]) => parts.map(str).filter(Boolean).join(" ");

/** What an agent sees for one listing: only fields MRED sent. */
export function listingDetails(r: MlsRecord) {
  const out: Record<string, unknown> = {
    mlsNumber: agentId(r.ListingId),
    status: str(r.StandardStatus) || str(r.MlsStatus),
    address: addressOf(r),
    city: str(r.City), state: str(r.StateOrProvince), zip: str(r.PostalCode),
    area: str(r.MLSAreaMajor) || str(r.SubdivisionName),
    propertyType: str(r.PropertyType), propertySubType: str(r.PropertySubType),
    listPrice: num(r.ListPrice), originalListPrice: num(r.OriginalListPrice), closePrice: num(r.ClosePrice),
    listDate: str(r.ListingContractDate) || str(r.OnMarketDate), contractDate: str(r.PurchaseContractDate), closeDate: str(r.CloseDate),
    daysOnMarket: num(r.DaysOnMarket) ?? num(r.CumulativeDaysOnMarket),
    bedrooms: num(r.BedroomsTotal), bathroomsFull: num(r.BathroomsFull), bathroomsHalf: num(r.BathroomsHalf),
    livingAreaSqft: num(r.LivingArea), lotSize: str(r.LotSizeDimensions) || num(r.LotSizeSquareFeet) || num(r.LotSizeAcres),
    yearBuilt: num(r.YearBuilt), garageSpaces: num(r.GarageSpaces) ?? num(r.ParkingTotal),
    taxAnnualAmount: num(r.TaxAnnualAmount), taxYear: num(r.TaxYear),
    associationFee: num(r.AssociationFee), associationFeeFrequency: str(r.AssociationFeeFrequency),
    listAgent: name(r.ListAgentFullName) || name(r.ListAgentFirstName, r.ListAgentLastName), listOffice: str(r.ListOfficeName),
    buyerAgent: name(r.BuyerAgentFullName) || name(r.BuyerAgentFirstName, r.BuyerAgentLastName), buyerOffice: str(r.BuyerOfficeName),
    remarks: str(r.PublicRemarks),
    updatedAt: str(r.ModificationTimestamp),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== "" && v !== null));
}
