import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { comparableListing, detailsFromPage } from "../../src/modules/cma-builder/comparable-details.js";
import { factRows } from "../../src/modules/property-intelligence/portals/portal.collect.js";
import { isoDate, money, PARSERS, splitAddr } from "../../src/modules/property-intelligence/portals/portal.parse.js";
import { listingState } from "../../src/modules/cma-builder/report-checks.js";
import { emptyPage } from "../../src/modules/property-intelligence/portals/portal.types.js";

// Real pages saved from one Firecrawl run (1037 N Laramie Ave, 2026-12-02). Too big for the repo, so these
// tests run where the files exist (output/cma-test) and skip elsewhere.
const D = new URL("../../../output/cma-test/1037-N-Laramie-Ave-Chicago-IL-60651/", import.meta.url).pathname;
const saved = (site: string) => existsSync(`${D}${site}.basic.md`) && existsSync(`${D}${site}.basic.raw.html`);
const parse = (site: "zillow" | "redfin" | "realtor") => PARSERS[site](readFileSync(`${D}${site}.basic.md`, "utf8"), readFileSync(`${D}${site}.basic.raw.html`, "utf8"), "https://example.test");

test("selected comparable enrichment ties price changes and time to pending to the exact sale", () => {
  const page = {
    ...emptyPage("redfin", "https://www.redfin.com/IL/Chicago/example/home/1"),
    description: "Example remarks",
    history: [
      { date: "2026-07-01", event: "Sold (MLS) (Closed)", price: 300_000 },
      { date: "2026-07-01", event: "Listing Removed" },
      { date: "2026-06-10", event: "Contingent (Contingent - Continue to Show)" },
      { date: "2026-06-06", event: "Price Changed", price: 302_000 },
      { date: "2026-06-01", event: "Listed (Active)", price: 310_000 },
    ],
  };
  const sale = { soldDate: "2026-07-01", soldPrice: 300_000 };
  const details = detailsFromPage(page, sale);
  assert.equal(details?.originalListPrice, 310_000);
  assert.equal(details?.listPrice, 302_000);
  assert.equal(details?.daysOnMarket, 9);
  assert.equal(detailsFromPage(page, { ...sale, soldPrice: 299_000 }), null);
  assert.equal(detailsFromPage({ ...page, history: [...page.history, { date: "2026-09-01", event: "Listed (Active)" }] }, sale)?.description, undefined);
});

test("enrichment accepts only the source portal's property-detail URL", () => {
  assert.equal(comparableListing({ source: "zillow", sourceUrl: "https://www.zillow.com/homedetails/example/123_zpid/?tracking=1" })?.url, "https://www.zillow.com/homedetails/example/123_zpid");
  assert.equal(comparableListing({ source: "zillow", sourceUrl: "https://www.redfin.com/IL/Chicago/example/home/123" }), null);
  assert.equal(comparableListing({ source: "redfin", sourceUrl: "https://www.redfin.com/city/29470/IL/Chicago" }), null);
});

test("helpers: money, dates, addresses", () => {
  assert.equal(money("$278K+"), 278000);
  assert.equal(money("$1,015,000"), 1015000);
  assert.equal(isoDate("11/24/2026"), "2026-11-24");
  assert.equal(isoDate("Sep 1, 2026"), "2026-09-01");
  assert.equal(isoDate("2026-11-18T01:21:13Z"), "2026-11-18");
  assert.deepEqual(splitAddr("1114 N Waller Ave, Chicago, IL 60651"), { address: "1114 N Waller Ave", city: "Chicago", state: "IL", zip: "60651" });
});

test("zillow page: facts, Zestimate range, comparables with photos, history, scores, photos", { skip: !saved("zillow") }, () => {
  const p = parse("zillow");
  assert.equal(p.ok, true);
  assert.equal(p.facts.listPrice, 269000);
  assert.equal(p.facts.beds, 4);
  assert.equal(p.facts.sqft, 1125);
  assert.equal(p.facts.parcel, "16044070080000");
  assert.deepEqual(p.estimates[0], { label: "Zestimate", value: 273600, low: 260000, high: 287000 });
  assert.equal(p.rentEstimate, 2281);
  assert.equal(p.comps.length, 5);
  assert.equal(p.comps[0]?.address, "1114 N Waller Ave");
  assert.match(p.comps[0]?.photoUrl ?? "", /^https:\/\/photos\.zillowstatic\.com\//);
  assert.ok(p.history.some(h => h.event === "Sold" && h.price === 80000));
  assert.equal(p.scores.walk, 77);
  assert.equal(p.photos.length, 40);
  assert.equal(p.facts.mlsNumber, "12806040");
  assert.equal(p.listingUpdated, "Nov 24, 2026 at 12:30pm");
});

test("redfin page: estimate, dated comparables, market, long tax history, climate risk", { skip: !saved("redfin") }, () => {
  const p = parse("redfin");
  assert.equal(p.estimates[0]?.value, 267319);
  assert.equal(p.comps.length, 5);
  assert.ok(p.comps.every(c => c.soldDate && c.price && c.url));
  assert.equal(p.market.saleToListPct, 99.5);
  assert.ok(p.taxes.length >= 10);
  assert.equal(p.scores.flood, 1);
  assert.equal(p.listingUpdated, "Nov 24, 2026 at 2:30pm");
  assert.equal(p.photos.length, 40);
});

test("realtor.com page: embedded data, three estimates as a range, photos", { skip: !saved("realtor") }, () => {
  const p = parse("realtor");
  assert.equal(p.facts.listPrice, 269000);
  assert.equal(p.facts.annualTax, 2616);
  assert.deepEqual(p.estimates[0], { label: "Realtor.com estimate", value: 280900, low: 227000, high: 280900 });
  assert.ok(p.history.some(h => h.event === "Sold" && h.date === "2002-04-19"));
  assert.equal(p.listingUpdated, "Nov 24, 2026 at 2:30pm"); // 20:30 UTC in Chicago time
  assert.equal(p.photos.length, 40);
});

test("facts side by side flag disagreements (listing vs county)", () => {
  const a = { ...emptyPage("zillow", "u"), ok: true, facts: { beds: 4, yearBuilt: 1975, sqft: 1125, cooling: "Central Air" } };
  const b = { ...emptyPage("redfin", "u"), ok: true, facts: { beds: 4, yearBuilt: 1975, sqft: 1130 } };
  const rows = factRows([a, b], { beds: 3, yearBuilt: 1910, sqft: 1125, cooling: "No Central A/C" }, {});
  const by = (k: string) => rows.find(r => r.key === k)!;
  assert.equal(by("beds").conflict, true);
  assert.equal(by("yearBuilt").conflict, true);
  assert.equal(by("sqft").conflict, false); // within 5%
  assert.equal(by("cooling").conflict, true);
  assert.equal(by("beds").values.county, "3");
});

test("search discovery: picks each portal's home page for this address, keeps other sites as references", async () => {
  const { addressParts, matchPortal, pickResults, discoverPortalLinks } = await import("../../src/modules/property-intelligence/portals/portal.discover.js");
  const a = addressParts("1037 N Laramie Ave, Chicago, IL 60651")!;
  assert.deepEqual({ number: a.number, street: a.street, zip: a.zip }, { number: "1037", street: "laramie", zip: "60651" });
  const results = [
    { url: "https://www.zillow.com/homes/for_sale/Chicago-IL-60651/" },
    { url: "https://www.zillow.com/homedetails/1037-N-Laramie-Ave-Chicago-IL-60651/3797463_zpid/" },
    { url: "https://www.realtor.com/realestateandhomes-detail/1037-N-Laramie-Ave_Chicago_IL_60651_M89740-35156" },
    { url: "https://www.redfin.com/IL/Chicago/1037-N-Laramie-Ave-60651/home/13280013" },
    { url: "https://www.redfin.com/IL/Chicago/1039-N-Laramie-Ave-60651/home/13280014" },
    { url: "https://www.homes.com/property/1037-n-laramie-ave-chicago-il/abc123/", title: "1037 N Laramie Ave" },
    { url: "https://www.compass.com/listing/1037-north-laramie-avenue-chicago-il-60651/1/" },
    { url: "https://www.forrent.com/il/chicago/60644/apartments" },
  ];
  const { links, others } = pickResults(results, a);
  assert.equal(links.zillow, results[1]!.url);
  assert.equal(links.realtor, results[2]!.url);
  assert.equal(links.redfin, results[3]!.url);
  assert.deepEqual(others.map(o => o.host), ["homes.com", "compass.com"]);
  // Wrong house, wrong ZIP, or not a home page → not accepted.
  assert.equal(matchPortal("https://www.redfin.com/IL/Chicago/1037-N-Laramie-Ave-60644/home/1", a), undefined);
  assert.equal(matchPortal("https://www.zillow.com/homedetails/10370-S-Laramie-Ave-Chicago-IL-60651/1_zpid/", a), undefined);
  assert.equal(matchPortal("http://www.zillow.com/homedetails/1037-N-Laramie-Ave-Chicago-IL-60651/3797463_zpid/", a), undefined);
  // One search call with the quoted street.
  let q = "";
  const d = await discoverPortalLinks("1037 N Laramie Ave, Chicago, IL 60651", new AbortController().signal, async query => ((q = query), { results, creditsUsed: 2 }));
  assert.equal(q, '"1037 N Laramie Ave" Chicago IL 60651');
  assert.equal(d?.creditsUsed, 2);
  assert.equal(Object.keys(d!.links).length, 3);
});

// Second home (Naperville, 2026-12-02): Redfin's other comparables layout and Realtor.com's recently sold cards.
const E = new URL("../../../output/cma-test/851-N-Eagle-St-Naperville-IL-60563/", import.meta.url).pathname;
const savedE = (site: string) => existsSync(`${E}${site}.basic.md`) && existsSync(`${E}${site}.basic.raw.html`);
const parseE = (site: "zillow" | "redfin" | "realtor") => PARSERS[site](readFileSync(`${E}${site}.basic.md`, "utf8"), readFileSync(`${E}${site}.basic.raw.html`, "utf8"), "https://example.test");

test("redfin, card layout after 'of N comparable homes': dated sales", { skip: !savedE("redfin") }, () => {
  const p = parseE("redfin");
  assert.equal(p.comps.length, 6);
  assert.deepEqual([p.comps[0]?.address, p.comps[0]?.price, p.comps[0]?.soldDate, p.comps[0]?.sqft], ["826 N Main St", 675000, "2026-09-10", 1431]);
  assert.ok(p.comps.every(c => c.soldDate && c.url && c.photoUrl));
});

test("realtor.com recently sold cards: address, price, specs, photo; 'Contact for price' skipped", { skip: !savedE("realtor") }, () => {
  const p = parseE("realtor");
  assert.equal(p.comps.length, 10);
  assert.deepEqual([p.comps[0]?.address, p.comps[0]?.zip, p.comps[0]?.price, p.comps[0]?.beds, p.comps[0]?.sqft], ["817 N Eagle St", "60563", 625000, 3, 1405]);
  assert.ok(!p.comps.some(c => c.address === "856 N Webster St"));
  assert.match(p.comps[0]?.photoUrl ?? "", /^https:\/\/ap\.rdcpix\.com\//);
});

test("off-market pages: no list price (the estimate isn't an asking price), MLS isn't the lender's NMLS number", { skip: !savedE("zillow") || !savedE("redfin") || !savedE("realtor") }, () => {
  const z = parseE("zillow");
  const rf = parseE("redfin");
  const rl = parseE("realtor");
  assert.equal(z.facts.status, "OTHER");
  assert.equal(z.facts.listPrice, undefined);
  assert.equal(z.estimates[0]?.value, 518700);
  assert.equal(z.facts.mlsNumber, "09470468");
  assert.equal(rf.facts.listPrice, undefined);
  assert.equal(rl.facts.listPrice, undefined);
  assert.ok(rl.history.some(h => h.event === "Listed for sale" && h.price === 293000), "the old asking price stays in the history");
  assert.equal(listingState([z, rf, rl]), "off_market");
});

test("on-market pages keep their list price", { skip: !saved("zillow") || !saved("redfin") }, () => {
  const z = parse("zillow");
  assert.equal(z.facts.listPrice, 269000);
  assert.equal(listingState([z, parse("redfin")]), "on_market");
});
