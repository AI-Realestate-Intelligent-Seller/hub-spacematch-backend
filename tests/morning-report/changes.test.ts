// npm run test:morning-report — the listing change log's diff.
import assert from "node:assert/strict";
import { test } from "node:test";
import { diffListing } from "../../src/modules/morning-report/morning-report.changes.js";

const before = { priceCents: 50_000_000, status: "Live", liveDate: "2026-12-01", mlsNumber: "123" };

test("price change", () =>
  assert.deepEqual(diffListing(before, { priceCents: 48_000_000 }), [{ field: "price", oldValue: "50000000", newValue: "48000000" }]));
test("same values → nothing", () => assert.deepEqual(diffListing(before, { priceCents: 50_000_000, status: "Live" }), []));
test("undefined keys ignored, null is a change", () =>
  assert.deepEqual(diffListing(before, { mlsNumber: null, liveDate: undefined }), [{ field: "mlsNumber", oldValue: "123", newValue: null }]));
test("several fields keep order price,status,liveDate,mlsNumber", () =>
  assert.deepEqual(diffListing(before, { mlsNumber: "9", status: "Under contract" }).map(c => c.field), ["status", "mlsNumber"]));
