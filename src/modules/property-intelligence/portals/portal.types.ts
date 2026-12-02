// What the CMA keeps from Zillow, Redfin and Realtor.com for one home (one Firecrawl page each, 1 credit).
// Everything here is parsed from untrusted page text: numbers are numbers, text is cut to length, and
// nothing is ever treated as instructions.

export const PORTAL_SITES = ["zillow", "redfin", "realtor"] as const;
export type PortalSite = (typeof PORTAL_SITES)[number];
export const SITE_LABEL: Record<PortalSite, string> = { zillow: "Zillow", redfin: "Redfin", realtor: "Realtor.com" };

export type PortalFacts = Partial<{
  listPrice: number;
  status: string;
  beds: number;
  baths: number;
  sqft: number;
  lotSqft: number;
  yearBuilt: number;
  propertyType: string;
  stories: number;
  garageSpaces: number;
  heating: string;
  cooling: string;
  basement: string;
  construction: string;
  annualTax: number;
  hoaMonthly: number;
  pricePerSqft: number;
  mlsNumber: string;
  parcel: string;
  listDate: string; // YYYY-MM-DD
  daysOnSite: number;
  views: number;
  saves: number;
  lat: number;
  lng: number;
}>;

export type PortalEstimate = { label: string; value: number; low?: number; high?: number };
export type PortalHistoryRow = { date: string; event: string; price?: number }; // date YYYY-MM-DD
export type PortalTaxRow = { year: number; tax?: number; assessed?: number };
export type PortalComp = {
  address: string;
  city?: string;
  state?: string;
  zip?: string;
  status: "sold" | "active";
  price: number;
  soldDate?: string; // YYYY-MM-DD
  beds?: number;
  baths?: number;
  sqft?: number;
  url?: string;
  photoUrl?: string;
  mlsNumber?: string;
};
export type PortalSchool = { name: string; grades?: string; distanceMi?: number; rating?: number };

export type PortalPage = {
  site: PortalSite;
  url: string;
  fetchedAt: string;
  ok: boolean;
  error?: string;
  creditsUsed?: number;
  facts: PortalFacts;
  estimates: PortalEstimate[];
  rentEstimate?: number;
  market: Partial<{ daysOnMarket: number; avgDaysToPending: number; saleToListPct: number; strongOffer: number; strongOfferChance: string }>;
  history: PortalHistoryRow[];
  taxes: PortalTaxRow[];
  comps: PortalComp[];
  scores: Partial<{ walk: number; transit: number; bike: number; flood: number; fire: number; heat: number; wind: number; air: number }>;
  floodZone?: string;
  schools: PortalSchool[];
  photos: string[];
  description?: string;
  /** When the listing last changed on that portal, as the portal says it (e.g. "Nov 24, 2026 at 2:30pm"). */
  listingUpdated?: string;
  /** Storage keys of the page as fetched (markdown + raw HTML): the backup. */
  backup?: { markdownKey: string; htmlKey: string };
};

export const emptyPage = (site: PortalSite, url: string): PortalPage => ({
  site,
  url,
  fetchedAt: new Date().toISOString(),
  ok: false,
  facts: {},
  estimates: [],
  market: {},
  history: [],
  taxes: [],
  comps: [],
  scores: {},
  schools: [],
  photos: [],
});

/** The county's building record for the subject (Cook County Assessor), for the side-by-side facts. */
export type CountyBuilding = Partial<{ yearBuilt: number; sqft: number; lotSqft: number; beds: number; rooms: number; fullBaths: number; halfBaths: number; stories: string; basement: string; cooling: string; heating: string; garage: string; exterior: string; condition: string; quality: string; taxYear: number }>;

/** One fact as each source reports it, flagged when the sources disagree. */
export type FactRow = { key: string; label: string; values: Partial<Record<PortalSite | "county" | "subject", string>>; conflict: boolean };

/** Stored on the CMA report (content.portals). */
export type PortalsResult = {
  addressKey: string;
  collectedAt: string;
  pages: PortalPage[];
  county?: CountyBuilding;
  factRows: FactRow[];
  /** Subject photos saved in storage (embedded into the report), with the site they came from. */
  photos: { key: string; source: PortalSite }[];
  /** Comparable photos saved in storage: portal photo URL → storage key. */
  compPhotos?: Record<string, string>;
  creditsUsed: number;
  notes: string[];
  /** Links found by the Firecrawl search (not pasted), plus other sites showing the same address. */
  discovered?: { query: string; links: Partial<Record<PortalSite, string>>; others: { url: string; title?: string; host: string }[]; creditsUsed: number };
};
