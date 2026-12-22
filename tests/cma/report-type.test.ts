import assert from "node:assert/strict";
import { test } from "node:test";
import type { CmaComparableRow, CmaReportRow } from "../../src/modules/cma-builder/cma-builder.model.js";
import { reportStyleOf, reportTypeOf } from "../../src/modules/cma-builder/cma-builder.types.js";
import { renderReportHtml } from "../../src/modules/cma-builder/report-html.js";

const listing = { id: "l1", address: "12 Oak St, Naperville, IL 60563", priceCents: 50_000_000, status: "Active", agentName: "Pat Agent", agentEmail: "pat@example.com" };

function report(content: Record<string, unknown>): CmaReportRow {
  return {
    id: "r1", listingId: "l1", version: 1, status: "draft", provider: "manual",
    params: { radiusMi: 1, soldWithinDays: 180, propertyTypes: ["single_family"], statuses: ["sold"], instructions: null, provider: "manual" },
    subject: { address: listing.address, street: "12 Oak St", city: "Naperville", state: "IL", zip: "60563", propertyType: "single_family", beds: 3, baths: 2, sqft: 1800, yearBuilt: 1990, condition: "average", features: [], lat: null, lng: null, askingPrice: 500000 },
    content: { executiveSummary: "Summary text.", pricingRecommendation: "Pricing text.", marketingRecommendations: "Marketing text.", recommendedLow: 480000, recommendedHigh: 520000, ...content },
    analysis: null, override: null, stages: [], askingPriceCents: 50_000_000,
    requestedByName: "Pat Agent", requestedByEmail: "pat@example.com", updatedAt: new Date("2026-12-01"), publishedAt: null,
  } as unknown as CmaReportRow;
}

const render = (content: Record<string, unknown>) => renderReportHtml({ report: report(content), comps: [] as CmaComparableRow[], listing: listing as never, audience: "agent", agent: null });

test("old reports with no type are full seller reports", () => {
  assert.equal(reportTypeOf({}), "seller");
  assert.equal(reportStyleOf({}), "full");
  assert.equal(reportTypeOf({ reportType: "buyer" }), "buyer");
  assert.equal(reportStyleOf({ reportStyle: "numbers" }), "numbers");
});

test("seller full report keeps the agent, team and listing plan chapters", async () => {
  const html = await render({});
  assert.match(html, /Comparative market analysis/);
  assert.match(html, /Prepared for the owners of 12 Oak St/);
  assert.match(html, /Your agent and team/);
  assert.match(html, /The SpaceMatch listing plan/);
  assert.match(html, /Three launch positions/);
  assert.doesNotMatch(html, /Offer prices/);
});

test("numbers only leaves out the agent, team and marketing chapters", async () => {
  const html = await render({ reportStyle: "numbers" });
  assert.doesNotMatch(html, /Your agent and team/);
  assert.doesNotMatch(html, /The SpaceMatch listing plan/);
  assert.doesNotMatch(html, /A note from your agent/);
  assert.match(html, /Summary text\./);
  assert.match(html, /Three launch positions/);
});

test("buyer report shows offer prices instead of a listing plan", async () => {
  const html = await render({ reportType: "buyer", buyerName: "Sam Buyer", recommendedListPrice: 495000 });
  assert.match(html, /Buyer offer review/);
  assert.match(html, /Prepared for Sam Buyer · Offer review for 12 Oak St/);
  assert.match(html, /Offer prices/);
  assert.match(html, /Opening/);
  assert.match(html, /Walk-away/);
  assert.match(html, /\$495,000/);
  assert.match(html, /Making the offer/);
  assert.doesNotMatch(html, /Three launch positions/);
  assert.doesNotMatch(html, /The SpaceMatch listing plan/);
  assert.doesNotMatch(html, /Prepared for the owners/);
});

test("buyer numbers only skips the offer-making chapter but keeps the prices", async () => {
  const html = await render({ reportType: "buyer", reportStyle: "numbers" });
  assert.match(html, /Offer prices/);
  assert.doesNotMatch(html, /Making the offer/);
  assert.match(html, /Prepared for the buyer/);
});

test("lease report speaks in monthly rent, with rent positions and the lease disclaimer", async () => {
  const comps = [{ id: "c1", status: "active", address: "40 Elm St", listPrice: 2300, beds: 3, baths: 2, sqft: 1700, distanceMi: 0.3, selected: true, source: "rentals", sourceUrl: null, adjustments: [] }] as unknown as CmaComparableRow[];
  const r = report({ reportType: "lease", recommendedLow: 2200, recommendedHigh: 2450, recommendedListPrice: 2350 });
  const html = await renderReportHtml({ report: r, comps, listing: listing as never, audience: "seller", agent: null });
  assert.match(html, /Lease analysis/);
  assert.match(html, /\$2,350\/mo/);
  assert.match(html, /Three rent positions/);
  assert.match(html, /Lease quickly/);
  assert.match(html, /not signed leases/);
  assert.match(html, /Rental 1/); // rental-site addresses stay hidden from the owner
  assert.doesNotMatch(html, /Three launch positions/);
  assert.doesNotMatch(html, /Offer prices/);
});
