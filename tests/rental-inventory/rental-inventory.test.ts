// Rental availability: website intake rules and the NEMA unit reader (ported from Viktor's scripts/rental-availability.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanWebsite, connectorFor, websiteKey } from "../../src/modules/rental-inventory/rental-inventory.defs.js";
import { dateFromLeasingPage, parseNema } from "../../src/modules/rental-inventory/rental-inventory.parser.js";

const row = `<div class="availabilities-list__item" data-unit="4215" data-rent="2432.00" data-floorplan="S-A" data-unit-beds="0" data-unit-bath="1" data-sqft="486" data-availability="10/28/2026">`;
const noMatches = "<p>It looks like residences matching your criteria are fully leased at this time.</p>";

test("only the reviewed leasing URL is fetched, regardless of supplied query or casing", () => {
  const canonical = "https://www.rentnemachicago.com/availability";
  assert.equal(cleanWebsite("RentNemaChicago.com/?utm_campaign=test"), canonical);
  assert.equal(connectorFor(canonical)?.url, canonical);
  assert.equal(connectorFor("https://www.rentnemachicago.com/privacy-policy"), null);
  assert.equal(connectorFor("https://www.rentnemachicago.com.real-estate.com/availability"), null);
  assert.equal(cleanWebsite("https://building-website.org/floorplans#start"), "https://building-website.org/floorplans");
  assert.equal(websiteKey("https://www.building-website.org/floorplans/"), "building-website.org/floorplans");
});

test("intake refuses non-web, local and credential-bearing addresses", () => {
  assert.equal(cleanWebsite("javascript:invalid"), null);
  assert.equal(cleanWebsite("http://building.com"), null);
  assert.equal(cleanWebsite("https://127.0.0.1"), null);
  assert.equal(cleanWebsite("https://foo.internal"), null);
  assert.equal(cleanWebsite("https://user:pass@rentnemachicago.com"), null);
  assert.equal(cleanWebsite("https://building.com:8443/x"), null);
});

test("reads individual advertised units, not the empty message or nested presentation cells", () => {
  assert.deepEqual(parseNema(`${row}<div class="availabilities-list__item__cell"></div>${noMatches}`), [
    { unit: "4215", rent: 2432, floorPlan: "S-A", beds: 0, baths: 1, sqft: 486, availableOn: "2026-10-28" },
  ]);
  assert.equal(dateFromLeasingPage("Available Now"), "now");
  assert.equal(dateFromLeasingPage("2/5/2027"), "2027-02-05");
});

test("failures never masquerade as an empty or partial snapshot", () => {
  assert.throws(() => parseNema(noMatches), /No verifiable unit rows/);
  assert.throws(() => parseNema(row + row), /Unrecognized unit details/);
  assert.throws(() => parseNema(row.replace("2432.00", "call")), /Unrecognized unit details/);
  assert.throws(() => dateFromLeasingPage("2/30/2027"), /Invalid availability date/);
});
