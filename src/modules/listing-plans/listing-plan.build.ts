// Builds a listing's Neighborhood & marketing plan (Michael 2026-11-08). Ported from convex/listingPlans.ts.
// Pipeline: free public data in code (Census geocoder, ACS via Census Reporter, Chicago community area,
// CPS attendance boundaries) → a few Claude web-search research calls → one Claude structured write-up.
// Runs in the worker (job "listingPlans.build"): it takes 1–3 minutes.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod/v4";
import { config } from "../../config/index.js";
import { logger } from "../../utils/logger.js";
import type { ListingRow } from "../listings/listing.model.js";

export const MICHAEL_PROMPT =
  "I just took this listing. Tell me the highlights of the neighborhood. Pull demographic data. I'm trying to find the ideal buyer to market to. If I live there, what would the lifestyle be? What are the school ratings? Identify cons for living in this neighborhood and give me objection handlers for those cons. Create a marketing plan for this listing and play the role of top marketer and top listing agent. The goal is to generate as many offers as possible. Add a neighborhood farming plan for this specific listing.";

// ---------- Free public data (no keys) ----------

const UA = { "User-Agent": "Mozilla/5.0 (SpaceMatch Hub listing plan)" };
async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${new URL(url).host} HTTP ${r.status}`);
  return (await r.json()) as T;
}

type Geo = { matched: string; lat: number; lon: number; tract?: string; placeGeoid?: string; placeName?: string; countyGeoid?: string; countyName?: string; schoolDistricts: string[] };
async function geocode(address: string): Promise<Geo | null> {
  const q = new URLSearchParams({ address, benchmark: "Public_AR_Current", vintage: "Current_Current", format: "json", layers: "Census Tracts,Incorporated Places,Counties,Unified School Districts,Elementary School Districts,Secondary School Districts" });
  const j = await getJson<{ result: { addressMatches: Array<{ matchedAddress: string; coordinates: { x: number; y: number }; geographies: Record<string, Array<Record<string, string>>> }> } }>(
    `https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?${q}`,
  );
  const m = j.result.addressMatches[0];
  if (!m) return null;
  const g = m.geographies;
  const tract = g["Census Tracts"]?.[0];
  const place = g["Incorporated Places"]?.[0];
  const county = g.Counties?.[0];
  const schoolDistricts = ["Unified School Districts", "Elementary School Districts", "Secondary School Districts"].flatMap(k => (g[k] ?? []).map(x => x.NAME ?? "")).filter(Boolean);
  return { matched: m.matchedAddress, lon: m.coordinates.x, lat: m.coordinates.y, tract: tract?.GEOID, placeGeoid: place?.GEOID, placeName: place?.NAME, countyGeoid: county?.GEOID, countyName: county?.NAME, schoolDistricts };
}

// ACS tables: housing, income, education, commute. Deliberately no race, ethnicity,
// age, sex, household/family type or other protected-class tables (Fair Housing).
const ACS_TABLES = "B01003,B19013,B25077,B25064,B25003,B25010,B15003,B08301,B25035,B25024";
type AcsRow = Record<string, number | string | null>;
async function acs(geoIds: string[]): Promise<{ release: string; areas: AcsRow[] }> {
  const q = new URLSearchParams({ table_ids: ACS_TABLES, geo_ids: geoIds.join(",") });
  const d = await getJson<{ data: Record<string, Record<string, { estimate: Record<string, number | null> }>>; geography: Record<string, { name: string }>; release: { name: string } }>(
    `https://api.censusreporter.org/1.0/data/show/latest?${q}`,
  );
  const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : null);
  const areas = geoIds
    .filter(g => d.data[g])
    .map(g => {
      const e = (t: string, c: string) => d.data[g]?.[t]?.estimate?.[`${t}${c}`] ?? 0;
      const sum = (t: string, cols: string[]) => cols.reduce((n, c) => n + e(t, c), 0);
      return {
        geoId: g,
        name: d.geography[g]?.name ?? g,
        population: e("B01003", "001"),
        medianHouseholdIncome: e("B19013", "001"),
        medianHomeValue: e("B25077", "001"),
        medianGrossRent: e("B25064", "001"),
        ownerOccupiedPct: pct(e("B25003", "002"), e("B25003", "001")),
        avgHouseholdSize: e("B25010", "001"),
        bachelorsOrHigherPct: pct(sum("B15003", ["022", "023", "024", "025"]), e("B15003", "001")),
        commuteTransitPct: pct(e("B08301", "010"), e("B08301", "001")),
        workFromHomePct: pct(e("B08301", "021"), e("B08301", "001")),
        walkOrBikePct: pct(sum("B08301", ["018", "019"]), e("B08301", "001")),
        medianYearBuilt: e("B25035", "001"),
        singleFamilyPct: pct(sum("B25024", ["002", "003"]), e("B25024", "001")),
        twoToFourUnitPct: pct(sum("B25024", ["004", "005"]), e("B25024", "001")),
      };
    });
  return { release: d.release.name, areas };
}

// Chicago open data (no key). CPS boundary datasets are per school year: update the
// ids each summer (catalog: data.cityofchicago.org "Attendance Boundaries SY2627").
const CHI_COMMUNITY_AREAS = "igwz-8jzy";
const CPS_ES = { id: "x72b-38qv", year: "SY2025-26" };
const CPS_HS = { id: "xg7c-d8rm", year: "SY2025-26" };
async function soqlAt<T>(dataset: string, lon: number, lat: number, select: string): Promise<T[]> {
  const q = new URLSearchParams({ $select: select, $where: `intersects(the_geom, 'POINT (${lon} ${lat})')` });
  return getJson<T[]>(`https://data.cityofchicago.org/resource/${dataset}.json?${q}`);
}
const titleCase = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b[a-z]/g, c => c.toUpperCase())
    .replace(/\bHs\b/, "HS");

type School = { name: string; level: string; grades: string; address: string; cpsId?: string; boundarySource: string };
async function chicagoFacts(geo: Geo) {
  const [ca, es, hs] = await Promise.all([
    soqlAt<{ community?: string }>(CHI_COMMUNITY_AREAS, geo.lon, geo.lat, "community"),
    soqlAt<{ short_name?: string; school_add?: string; boundarygr?: string; school_id?: string }>(CPS_ES.id, geo.lon, geo.lat, "short_name,school_add,boundarygr,school_id"),
    soqlAt<{ school_nam?: string; school_add?: string; boundarygr?: string; school_id?: string }>(CPS_HS.id, geo.lon, geo.lat, "school_nam,school_add,boundarygr,school_id"),
  ]);
  const schools: School[] = [];
  for (const s of es)
    if (s.short_name)
      schools.push({ name: `${titleCase(s.short_name)} Elementary`, level: "Elementary (attendance boundary)", grades: (s.boundarygr ?? "").replace(/\s/g, ""), address: titleCase((s.school_add ?? "").replace(/\s+/g, " ")), cpsId: s.school_id, boundarySource: `City of Chicago Data Portal, CPS elementary attendance boundaries ${CPS_ES.year}` });
  for (const s of hs)
    if (s.school_nam)
      schools.push({ name: titleCase(s.school_nam.replace(/\bHS\b/, "High School")), level: "High school (attendance boundary)", grades: (s.boundarygr ?? "").replace(/\s/g, ""), address: titleCase((s.school_add ?? "").replace(/\s+/g, " ")), cpsId: s.school_id, boundarySource: `City of Chicago Data Portal, CPS high school attendance boundaries ${CPS_HS.year}` });
  return { communityArea: ca[0]?.community ? titleCase(ca[0].community) : undefined, schools };
}

// ---------- Claude ----------

let client: Anthropic | undefined;
function claude(): Anthropic {
  const apiKey = config.listingPlans.anthropicKey;
  if (!apiKey) throw new Error("The Anthropic key isn't set (ANTHROPIC_API_KEY), so plans can't be written yet.");
  client ??= new Anthropic({ apiKey });
  return client;
}
// Server-side fallback: if Claude declines (safety classifier), the API retries on another model in the same call.
const FALLBACK = { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const };

const RESEARCH_SYSTEM = `You research one question for a real estate listing in the Chicago area using web search.
Report only facts you found, as short bullet points, each ending with the source name and URL in parentheses.
Prefer official and primary sources (city, county, school district, Illinois Report Card, transit agencies). Include numbers with their dates.
Never describe the people who live in an area (no race, religion, national origin, family status, age or other protected traits) and never characterize safety; link the official crime data portal instead.
If you cannot find something, say so in one line. No intro, no conclusion. At most 350 words.`;

/** One web-research question → a short sourced digest. */
async function research(question: string): Promise<string> {
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: question }];
  let text = "";
  // Server-side search loops can pause; resume up to 3 times by sending the turn back unchanged.
  for (let turn = 0; turn < 4; turn++) {
    const r = await claude().beta.messages.create({
      ...FALLBACK,
      model: config.listingPlans.model,
      max_tokens: 8000,
      system: RESEARCH_SYSTEM,
      output_config: { effort: "low" },
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 3, user_location: { type: "approximate", city: "Chicago", region: "Illinois", country: "US", timezone: "America/Chicago" } }],
      messages,
    });
    text += r.content.map(b => (b.type === "text" ? b.text : "")).join("");
    if (r.stop_reason === "refusal") throw new Error("Claude declined this research question.");
    if (r.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: r.content });
  }
  return text.trim().slice(0, 14_000);
}

const RULES = `You are SpaceMatch Inc.'s top listing agent and top marketer (Chicago; a team of Real Broker, LLC). Write the plan an agent can act on today.
VOICE: confident, specific, punchy. Short sentences. No buzzwords, no emoji, no filler, no hedging in the body. Write like a top producer briefing a teammate.
FACTS: use only facts in DATA. Every number (price, taxes, beds, income, school scores, days on market, distances) must come from DATA; name its source in the source field. If a fact is missing, do not guess: leave it out, and put the check in verify_before_using (max 8 short items, most important first). Never invent business names, distances, walk times or stats. Never mention other brokerages, listing agents or their sites by name in the body (they only appear in sources). Agent notes in DATA beat web data.
FAIR HOUSING (federal FHA, Illinois Human Rights Act, Chicago Human Rights Ordinance): never describe, target, include or exclude buyers by race, color, religion, national origin, ancestry, sex, sexual orientation, gender identity, disability, familial status (no "families", "kids", "growing family", "empty nesters"), age (no "young professionals", "millennials", "retirees"), marital status, military status, source of income, immigration status or arrest record. Buyer profiles = needs, lifestyle and property fit (e.g. "buyer who wants a garage, a yard and the trail nearby", "house-hacker who wants rental income", "buyer upgrading from a condo who wants outdoor space"). Describe the property and amenities, never the people who live there. Demographic data is neighborhood and pricing context only, never a targeting tool. Schools: state the facts and name the source; no "great schools"/"good area" claims; tell buyers to confirm enrollment with the district. Safety/crime: never characterize; the objection handler points buyers to the official data source. Paid social runs under Meta's Housing Special Ad Category (no age/gender/ZIP targeting, 15-mile minimum radius).
SPACEMATCH ASSETS to use where they fit: Stagifi staging, Giraffe360 media day (photos, 3D tour, floor plan), Coming Soon pre-marketing to the 23,000+ buyer and investor database, Instagram Reel on @spacematchchicago (36,500+ followers), YouTube Short, listing landing page, broker broadcast, Seller Portal live page for the seller, 14-day launch (open houses, Day-7 report, Day-14 price checkpoint), Hub Seller mailers (Just Listed / Just Sold 6x11 jumbo cards via Lob), Hub Seller lists (owner lists by ZIP), Lofty CRM drips. Check MRED Coming Soon and Clear Cooperation rules before any off-MLS marketing.
SOURCES: the source fields and the sources list name real sources (Census, CPS, GreatSchools, a website) with their URLs from DATA. Body text never says "Source:", "DATA", "user brief", "agent request" or "SpaceMatch assets".
LENGTH LIMITS: property_snapshot max 10; neighborhood_highlights max 7; demographics_takeaways max 5; buyer_profiles 3-5; lifestyle max 6 short paragraphs; schools only the assigned/boundary schools, max 6; cons max 7; marketing phases max 5 with max 7 actions each; content_ideas max 7; offer_strategy max 7; farming touches max 8; verify_before_using max 8; sources max 20. Body fields never say "verify", "confirm" or "not established": state what DATA supports, skip what it does not, and put every check in verify_before_using.
GOAL: as many offers as possible: pricing strategy, showing windows, agent-to-agent outreach, offer-deadline tactics done ethically (no fake offers, present all offers promptly).
If DATA shows the home is already active on the MLS, plan a strong active launch, not a fake Coming Soon.`;

const s = z.string();
export const PlanSchema = z.object({
  headline: z.string().describe("one-line positioning statement for the listing"),
  property_snapshot: z.array(z.object({ label: s, value: s, source: s })),
  neighborhood_highlights: z.array(z.object({ title: s, detail: s, source: s })),
  demographics_takeaways: z.array(z.string().describe("what the census numbers mean for pricing and positioning (never targeting)")),
  buyer_profiles: z.array(z.object({ name: s, why_this_home: s, where_to_reach: s, message: s })),
  lifestyle: z.array(z.string().describe("a day living here, second person, concrete places from DATA")),
  schools: z.array(z.object({ name: s, grades: s, ratings: s, source: s })),
  cons: z.array(z.object({ con: s, objection_handler: s })),
  marketing_plan: z.object({
    pricing_strategy: s,
    phases: z.array(z.object({ phase: s, when: s, actions: z.array(s) })),
    content_ideas: z.array(z.object({ format: s, idea: s, hook: s })),
    offer_strategy: z.array(s),
  }),
  farming_plan: z.object({ area: s, list_size_note: s, touches: z.array(z.object({ when: s, channel: s, action: s })), door_knock_script: s }),
  verify_before_using: z.array(s),
  sources: z.array(z.object({ name: s, url: s })),
});
export type Plan = z.infer<typeof PlanSchema>;

/** Keeps the page tidy if the model runs past a list limit. */
function trimPlan(p: Plan): Plan {
  return {
    ...p,
    property_snapshot: p.property_snapshot.slice(0, 10),
    neighborhood_highlights: p.neighborhood_highlights.slice(0, 7),
    demographics_takeaways: p.demographics_takeaways.slice(0, 5),
    buyer_profiles: p.buyer_profiles.slice(0, 5),
    lifestyle: p.lifestyle.slice(0, 6),
    schools: p.schools.slice(0, 6),
    cons: p.cons.slice(0, 7),
    marketing_plan: {
      ...p.marketing_plan,
      phases: p.marketing_plan.phases.slice(0, 5).map(ph => ({ ...ph, actions: ph.actions.slice(0, 7) })),
      content_ideas: p.marketing_plan.content_ideas.slice(0, 7),
      offer_strategy: p.marketing_plan.offer_strategy.slice(0, 7),
    },
    farming_plan: { ...p.farming_plan, touches: p.farming_plan.touches.slice(0, 8) },
    verify_before_using: p.verify_before_using.slice(0, 8),
    sources: p.sources.slice(0, 20),
  };
}

async function writePlan(data: unknown): Promise<Plan> {
  // Streamed: the SDK refuses a non-streaming request this large (it could pass its 10-minute limit).
  // finalMessage() waits for the whole answer and parses it like messages.parse().
  const stream = claude().beta.messages.stream({
    ...FALLBACK,
    model: config.listingPlans.model,
    max_tokens: 32000,
    system: RULES,
    output_config: { effort: "high", format: betaZodOutputFormat(PlanSchema) },
    messages: [{ role: "user", content: `AGENT REQUEST (answer every part):\n${MICHAEL_PROMPT}\n\nDATA:\n${JSON.stringify(data)}` }],
  });
  const r = await stream.finalMessage();
  if (r.stop_reason === "refusal") throw new Error("Claude declined to write this plan.");
  if (r.stop_reason === "max_tokens") throw new Error("The write-up ran too long and was cut off.");
  if (!r.parsed_output) throw new Error("The write-up came back empty.");
  return trimPlan(r.parsed_output);
}

// ---------- The pipeline ----------

export type BuildInput = { listing: ListingRow; price: string | null; neighborhood?: string | null; notes?: string | null };
export type BuildResult = { facts: Record<string, unknown>; plan: Plan };

export async function buildPlan(input: BuildInput, step: (s: string, facts?: Record<string, unknown>) => Promise<void>): Promise<BuildResult> {
  const l = input.listing;
  await step("Locating the property");
  const geo = await geocode(l.address).catch(() => null);
  const isChicago = !!geo?.placeName && /^Chicago city$/i.test(geo.placeName);

  await step("Pulling census data and school boundaries");
  const geoIds = geo ? [geo.tract && `14000US${geo.tract}`, geo.placeGeoid && `16000US${geo.placeGeoid}`, geo.countyGeoid && `05000US${geo.countyGeoid}`].filter((x): x is string => !!x) : [];
  const [census, chi] = await Promise.all([
    geoIds.length ? acs(geoIds).catch(e => ({ error: String(e) })) : Promise.resolve({ error: "Address not found by the Census geocoder" }),
    geo && isChicago
      ? chicagoFacts(geo).catch(e => ({ communityArea: undefined, schools: [] as School[], error: String(e).slice(0, 200) }))
      : Promise.resolve({ communityArea: undefined, schools: [] as School[] }),
  ]);
  const place = isChicago ? "Chicago, IL" : geo?.placeName ? `${geo.placeName.replace(/ (city|village|town)$/i, "")}, IL` : "";
  const hood = input.neighborhood || chi.communityArea || (geo?.placeName ?? "").replace(/ (city|village|town)$/i, "") || "";
  const where = `${l.address}${hood ? ` (${hood}${place && !l.address.includes(place.split(",")[0]!) ? `, ${place}` : ""})` : ""}`;

  await step("Researching the neighborhood, schools and market");
  const schoolQ = chi.schools.length
    ? chi.schools.map(sc => `${sc.name} ${sc.address} (CPS ${sc.cpsId ?? ""}): latest Illinois Report Card summative designation, proficiency or graduation rate, and GreatSchools rating`)
    : geo?.schoolDistricts.length
      ? geo.schoolDistricts.map(d => `${d}: which school is ${l.address} assigned to (attendance boundary / school finder), and that school's latest Illinois Report Card summative designation and GreatSchools rating`)
      : [`Public schools assigned to ${l.address}: elementary, middle and high school names and districts, with latest Illinois Report Card summative designation and GreatSchools ratings`];
  const queries: Record<string, string> = {
    listing: `${l.address}${l.mlsNumber ? ` MLS ${l.mlsNumber}` : ""} home listing details: price, beds, baths, square feet, taxes, year built, features`,
    neighborhood: `Neighborhood around ${where}: highlights, parks, trails, restaurants, coffee, shopping streets, transit (CTA/Metra/Pace), new developments 2025 2026`,
    cons: `Downsides of living in ${hood || where} that home buyers raise: traffic, parking, noise, property taxes, flooding, construction, plus the official crime data portal link`,
    market: `${hood || where} housing market 2026: median sale price, days on market, sale-to-list, inventory`,
  };
  schoolQ.slice(0, 3).forEach((q, i) => {
    queries[`schools_${i + 1}`] = q;
  });
  const keys = Object.keys(queries);
  const results = await Promise.all(keys.map(k => research(queries[k]!).catch(e => `SEARCH FAILED: ${String(e).slice(0, 200)}`)));
  if (results.every(r => r.startsWith("SEARCH FAILED"))) throw new Error(`Web research failed: ${results[0]!.slice(15, 200)}`);
  const web = Object.fromEntries(keys.map((k, i) => [k, results[i]]));

  const facts = {
    matchedAddress: geo?.matched ?? null,
    neighborhood: hood || null,
    communityArea: chi.communityArea ?? null,
    census,
    schools: chi.schools,
    schoolDistricts: geo?.schoolDistricts ?? [],
    chicagoDataError: "error" in chi ? chi.error : undefined,
    builtAt: Date.now(),
  };
  await step("Writing your plan (about a minute)", facts);

  const data = {
    listing: { address: l.address, mls: l.mlsNumber ?? null, listPrice: input.price, status: l.status, neighborhood: hood || null, agentNotes: input.notes ?? null, listingAgent: l.agentName },
    census_acs_official: { source: "U.S. Census Bureau ACS 5-year (via Census Reporter)", ...census },
    school_boundaries_official: chi.schools.length ? chi.schools : "No official attendance-boundary feed for this address; use web_research for the assigned schools and flag the assignment for verification.",
    school_districts_official: geo?.schoolDistricts.length ? { source: "U.S. Census Bureau geocoder (school district boundaries)", districts: geo.schoolDistricts } : null,
    web_research: web,
  };
  const plan = await writePlan(data);
  logger.info("listing plan built", { listingId: l.id, searches: keys.length });
  return { facts, plan };
}
