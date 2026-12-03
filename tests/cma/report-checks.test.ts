import assert from "node:assert/strict";
import { test } from "node:test";
import { factDifferences, isAttachedHome, listingState, marketTrend, remarksHeadline, settingSentences } from "../../src/modules/cma-builder/report-checks.js";
import { emptyPage, type PortalPage } from "../../src/modules/property-intelligence/portals/portal.types.js";

const page = (site: PortalPage["site"], facts: PortalPage["facts"], extra: Partial<PortalPage> = {}): PortalPage => ({ ...emptyPage(site, `https://${site}.test`), ok: true, facts, ...extra });
const subject = (s: Record<string, unknown>) => ({ address: "1 Main St", propertyType: "single_family", ...s }) as never;

test("fact differences name each website and the county record", () => {
  const d = factDifferences(subject({ beds: 4, baths: 1, sqft: 1125, yearBuilt: 1975 }),
    [page("zillow", { beds: 3, baths: 2, sqft: 936, yearBuilt: 1948 }), page("redfin", { beds: 3, baths: 2, sqft: 936, yearBuilt: 1948 }), page("realtor", { beds: 4, baths: 1, sqft: 1125, yearBuilt: 1975 })],
    [{ label: "Year built", value: 1910 }]);
  assert.equal(d.Bedrooms, "Zillow and Redfin: 3");
  assert.equal(d["Year built"], "Zillow and Redfin: 1948 · County record: 1910");
  assert.equal(d["Living area"], "Zillow and Redfin: 936");
});

test("property type: a condo saved as single-family is flagged; matching facts are not", () => {
  const d = factDifferences(subject({ beds: 3 }), [page("zillow", { propertyType: "Condo", beds: 3 }), page("redfin", { propertyType: "Condo", beds: 3 })], [{ label: "Property type", value: "Condominium" }]);
  assert.equal(d.Property, "Zillow and Redfin: condo · County record: condo");
  assert.equal(d.Bedrooms, undefined);
});

test("attached homes: condo type, HOA fee or county condo class; houses are not", () => {
  assert.equal(isAttachedHome(subject({}), [page("zillow", { hoaMonthly: 425 })], []), true);
  assert.equal(isAttachedHome(subject({}), [], [{ label: "Property type", value: "Condominium" }]), true);
  assert.equal(isAttachedHome(subject({}), [page("zillow", { propertyType: "SingleFamily" })], [{ label: "Property type", value: "Single-Family" }]), false);
});

test("listing state: any for-sale/contingent page means on market; all off-market means off market", () => {
  assert.equal(listingState([page("zillow", { status: "FOR_SALE" }), page("redfin", { status: "Contingent" })]), "on_market");
  assert.equal(listingState([page("zillow", { status: "OTHER" }), page("redfin", { status: "Off market" }), page("realtor", { status: "sold" })]), "off_market");
  assert.equal(listingState([page("zillow", {})]), "unknown");
});

test("setting sentences and remarks headline come from the listing text", () => {
  const desc = "Welcome home! This inviting home offers four bedrooms. Conveniently situated near John Hay Community Academy and public transportation. Schedule a showing.";
  assert.equal(settingSentences(desc), "Conveniently situated near John Hay Community Academy and public transportation.");
  assert.equal(settingSentences("This home is located at 851 N Eagle St. Bus lines are nearby (within 0.3 miles). Parking is located at the rear."), "Bus lines are nearby (within 0.3 miles).");
  assert.equal(remarksHeadline("Welcome home to this beautifully updated 4-bedroom home. More text."), "Welcome home to this beautifully updated 4-bedroom home.");
  assert.equal(remarksHeadline("A 4-bedroom, 2.5-bathroom home. Next."), "A 4-bedroom, 2.5-bathroom home.");
});

test("market trend compares the older and newer halves of the sales", () => {
  const sale = (d: string, price: number) => ({ status: "sold", soldDate: d, soldPrice: price, sqft: 1000 }) as const;
  const flat = marketTrend([sale("2026-01-01", 300000), sale("2026-01-15", 302000), sale("2026-02-01", 310000), sale("2026-03-01", 305000), sale("2026-07-01", 306000), sale("2026-07-15", 303000), sale("2026-08-01", 300000), sale("2026-09-01", 312000)]);
  assert.equal(flat?.direction, "flat");
  assert.equal(flat?.basis, "price per sq ft");
  const up = marketTrend([sale("2026-01-01", 300000), sale("2026-01-15", 300000), sale("2026-02-01", 300000), sale("2026-03-01", 300000), sale("2026-07-01", 330000), sale("2026-07-15", 330000), sale("2026-08-01", 330000), sale("2026-09-01", 330000)]);
  assert.equal(up?.direction, "rising");
  assert.equal(up?.changePct, 10);
  assert.equal(marketTrend([sale("2026-01-01", 300000), sale("2026-02-01", 300000), sale("2026-07-01", 330000), sale("2026-08-01", 330000), sale("2026-09-01", 330000), sale("2026-10-01", 330000)]), null, "6 sales are too few");
});

test("request upgrades keep their year; known issues get buyer-reaction allowances", async () => {
  const { splitFeature, instructionLine, issueAllowances } = await import("../../src/modules/cma-builder/report-checks.js");
  assert.deepEqual(splitFeature("Kitchen (2021): new cabinets"), { item: "Kitchen", year: "2021", notes: "new cabinets" });
  assert.deepEqual(splitFeature("Roof (2019)"), { item: "Roof", year: "2019" });
  assert.deepEqual(splitFeature("Central air"), { item: "Central air" });
  const instr = "Other upgrades: new deck\nKnown issues: Kitchen needs work, floors need refinishing; whole house needs paint\nPurpose: Listing";
  assert.equal(instructionLine(instr, "Known issues"), "Kitchen needs work, floors need refinishing; whole house needs paint");
  assert.equal(instructionLine(instr, "Other upgrades"), "new deck");
  const a = issueAllowances(instructionLine(instr, "Known issues"));
  assert.deepEqual(a.map(x => [x.label, x.allowance]), [["Kitchen needs work", 15000], ["Paint and floors", 8000], ["Paint and floors", null]]);
});
