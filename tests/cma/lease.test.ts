// Unit tests: lease CMA (rent valuation, rental page parser). No database or network.
//   npm run test:cma
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Comparable, SubjectProperty } from "../../src/modules/cma-builder/cma-builder.types.js";
import { isLease, reportTypeOf } from "../../src/modules/cma-builder/cma-builder.types.js";
import { analyze, leaseView } from "../../src/modules/cma-builder/engine/valuation.js";
import { jsonBlobs, parseRentals, rentalUrls } from "../../src/modules/cma-builder/providers/rentals.provider.js";

const NOW = new Date("2026-12-22T12:00:00Z");
const subject: SubjectProperty = { address: "1114 N Waller Ave, Chicago, IL 60651", city: "Chicago", state: "IL", zip: "60651", propertyType: "single_family", beds: 3, baths: 2, sqft: 1500, askingPrice: 2400 };

let n = 0;
const rental = (o: Partial<Comparable>): Comparable => ({
  id: `r${++n}`, status: "active", address: `${100 + n} Test St`, propertyType: "single_family",
  listPrice: 2300, listDate: "2026-12-01", beds: 3, baths: 2, sqft: 1500, distanceMi: 0.4, selected: true, adjustments: [], ...o,
});

describe("lease report type", () => {
  it("reads lease from the content", () => {
    assert.equal(reportTypeOf({ reportType: "lease" } as never), "lease");
    assert.equal(isLease({ reportType: "lease" } as never), true);
    assert.equal(isLease({ reportType: "seller" } as never), false);
    assert.equal(isLease(undefined as never), false);
  });
});

describe("leaseView", () => {
  it("turns asking rents into priced comparables and drops ones without a rent", () => {
    const out = leaseView([rental({ listPrice: 2100 }), rental({ listPrice: null, originalListPrice: null })]);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.status, "sold");
    assert.equal(out[0]!.soldPrice, 2100);
    assert.equal(out[0]!.soldDate, "2026-12-01");
    assert.equal(out[0]!.rent, true);
  });

  it("values a home in monthly rent, rounded to $25 not $1,000", () => {
    const comps = leaseView([rental({ listPrice: 2250 }), rental({ listPrice: 2300 }), rental({ listPrice: 2350 }), rental({ listPrice: 2400 })]);
    const a = analyze(subject, comps, { radiusMi: 1, soldWithinDays: 180 }, {}, NOW);
    assert.equal(a.status, "ok");
    assert.ok(a.estimatedValue! >= 2250 && a.estimatedValue! <= 2400, `estimate ${a.estimatedValue}`);
    assert.equal(a.estimatedValue! % 25, 0);
    assert.equal(a.valueRange!.low % 25, 0);
    assert.ok(a.valueRange!.high > 2000);
  });

  it("suggests monthly bathroom allowances, not sale-sized ones", () => {
    const comps = leaseView([rental({ baths: 1 }), rental({}), rental({}), rental({})]);
    const a = analyze(subject, comps, { radiusMi: 1, soldWithinDays: 180 }, {}, NOW);
    const bath = a.scores.flatMap(s => s.suggestions).find(s => s.category === "bathrooms");
    assert.equal(bath?.amount, 100);
  });
});

describe("rental pages", () => {
  it("builds the Zillow and Realtor.com rental search URLs from the subject", () => {
    assert.deepEqual(rentalUrls(subject), { realtor: "https://www.realtor.com/apartments/60651", zillow: "https://www.zillow.com/chicago-il-60651/rentals/" });
    assert.deepEqual(rentalUrls({ address: "1 Main St" }), {});
  });

  it("reads Zillow search results embedded in __NEXT_DATA__", () => {
    const data = { props: { pageProps: { searchPageState: { cat1: { searchResults: { listResults: [
      { zpid: "123", address: "1200 N Waller Ave, Chicago, IL 60651", unformattedPrice: 2150, price: "$2,150/mo", beds: 3, baths: 1.5, area: 1300, latLong: { latitude: 41.9, longitude: -87.76 }, detailUrl: "/homedetails/123_zpid/" },
      { zpid: "124", address: "1300 N Waller Ave, Chicago, IL 60651", price: "$450,000", unformattedPrice: 450000, beds: 3 },
      { zpid: "125", address: "1400 N Waller Ave, Chicago, IL 60651", price: "$95/day", beds: 1 },
    ] } } } } } };
    const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></html>`;
    const out = parseRentals(html, "zillow");
    assert.equal(out.length, 1);
    assert.equal(out[0]!.listPrice, 2150);
    assert.equal(out[0]!.status, "active");
    assert.equal(out[0]!.address, "1200 N Waller Ave");
    assert.equal(out[0]!.city, "Chicago");
    assert.equal(out[0]!.zip, "60651");
    assert.equal(out[0]!.lat, 41.9);
    assert.equal(out[0]!.sqft, 1300);
    assert.equal(out[0]!.sourceUrl, "https://www.zillow.com/homedetails/123_zpid/");
  });

  it("reads Realtor.com rentals with nested location and description", () => {
    const data = { props: { pageProps: { properties: [{
      property_id: "9876", list_price: 1950, href: "https://www.realtor.com/rentals/details/x",
      description: { beds: 2, baths: 1, sqft: 900 },
      location: { address: { line: "4400 W Division St", city: "Chicago", state_code: "IL", postal_code: "60651", coordinate: { lat: 41.9, lon: -87.73 } } },
    }] } } };
    const out = parseRentals(`<script id="__NEXT_DATA__">${JSON.stringify(data)}</script>`, "realtor");
    assert.equal(out.length, 1);
    assert.equal(out[0]!.listPrice, 1950);
    assert.equal(out[0]!.beds, 2);
    assert.equal(out[0]!.lng, -87.73);
    assert.equal(out[0]!.sourceRecordId, "9876");
  });

  it("ignores broken JSON and pages without listings", () => {
    assert.deepEqual(jsonBlobs("<script>{not json}</script><script>var x = 1;</script>"), []);
    assert.deepEqual(parseRentals("<html>no data</html>", "zillow"), []);
  });
});
