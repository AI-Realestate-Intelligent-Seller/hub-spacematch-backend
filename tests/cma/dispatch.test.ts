// Unit tests: older CMA requests → CMA Builder fields (pure mapping). No database or network.
//   npm run test:cma
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CmaRequestRow } from "../../src/modules/cma/cma.model.js";
import { builderFields, dollars, kindOf } from "../../src/modules/cma/cma.dispatch.js";
import { requestBody } from "../../src/modules/cma-builder/cma-builder.validation.js";

const base = {
  id: "q1", reportType: "sale", kind: "residential", lease: null, investor: null, commercial: null, attachments: [],
  agentName: "Pat Agent", agentEmail: "pat@example.com", clientName: "Sam Owner", street: "1114 N Waller Ave", unit: null,
  city: "Chicago", state: "IL", zip: "60651", propertyType: "Single-family", beds: "3", bathsFull: "2", bathsHalf: "1", sqft: "1,600",
  yearBuilt: "1925", basement: "Full, finished", garage: "2-car detached", hoaDues: null, condition: "Partially updated",
  upgrades: [{ item: "Kitchen", year: "2021" }], otherUpgrades: null, knownIssues: "Roof is 20 years old", sellerPriceExpectation: "$450k",
  timeline: "Spring", purpose: "Listing appointment", neededBy: null, branding: "SpaceMatch", schools: null, compNotes: "Stay west of Cicero", notes: null,
} as unknown as CmaRequestRow;

const params = { radiusMi: 1, soldWithinDays: 180, propertyTypes: [], statuses: ["sold", "active"], provider: "manual" };

describe("older CMA request → CMA Builder", () => {
  it("knows seller, buyer and lease requests apart", () => {
    assert.equal(kindOf(base), "seller");
    assert.equal(kindOf({ ...base, purpose: "Buyer offer support" }), "buyer");
    assert.equal(kindOf({ ...base, reportType: "lease" }), "lease");
  });

  it("reads prices the way agents type them", () => {
    assert.equal(dollars("$450k"), 450_000);
    assert.equal(dollars("1.2 million"), 1_200_000);
    assert.equal(dollars("$2,400/mo", 100), 2400);
    assert.equal(dollars("soon"), null);
  });

  it("maps a sale request to a valid builder request", () => {
    const f = builderFields(base);
    assert.equal(f.address, "1114 N Waller Ave, Chicago, IL 60651");
    assert.equal(f.subject.propertyType, "single_family");
    assert.equal(f.subject.baths, 2.5);
    assert.equal(f.subject.sqft, 1600);
    assert.equal(f.subject.garageSpaces, 2);
    assert.equal(f.subject.askingPrice, 450_000);
    assert.ok(f.subject.features?.includes("Kitchen (2021)"));
    assert.match(f.instructions ?? "", /Known issues: Roof is 20 years old/);
    assert.match(f.instructions ?? "", /Comp preferences: Stay west of Cicero/);
    const parsed = requestBody.safeParse({ ...params, subject: f.subject, instructions: f.instructions, reportType: "seller" });
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  });

  it("maps a lease request: the asking price is the monthly rent, lease answers go in the instructions", () => {
    const lease = { ...base, reportType: "lease", propertyType: "Condo", garage: null, sellerPriceExpectation: null, lease: { askingRent: "$2,400", parking: "1 garage space", pets: "Cats ok", leaseTerm: "12 months", availableDate: "2027-02-01" } } as unknown as CmaRequestRow;
    const f = builderFields(lease);
    assert.equal(f.subject.propertyType, "condo");
    assert.equal(f.subject.askingPrice, 2400);
    assert.equal(f.subject.garageSpaces, 1);
    assert.ok(f.subject.features?.includes("Pets: Cats ok"));
    assert.match(f.instructions ?? "", /Lease analysis/);
    assert.match(f.instructions ?? "", /Lease term: 12 months/);
    const parsed = requestBody.safeParse({ ...params, statuses: ["active"], provider: "rentals", subject: f.subject, instructions: f.instructions, reportType: "lease" });
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  });

  it("drops facts outside the builder's limits instead of failing", () => {
    const f = builderFields({ ...base, sqft: "90000", yearBuilt: "3020", beds: "99" } as CmaRequestRow);
    assert.equal(f.subject.sqft, null);
    assert.equal(f.subject.yearBuilt, null);
    assert.equal(f.subject.beds, null);
    assert.match(f.instructions ?? "", /Building size: 90,000 sq ft/);
  });
});
