// MRED MLS helpers (no token, no network, no database).
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentId, listingDetails, mlsNumber, periodRange, saleRow } from "../../src/modules/mred/mred.defs.js";

test("mred: MLS numbers people type", () => {
  assert.equal(mlsNumber("12345678"), "12345678");
  assert.equal(mlsNumber("MLS #12345678"), "12345678");
  assert.equal(mlsNumber("#12345678"), "12345678");
  assert.equal(mlsNumber("mrd12345678"), "12345678");
  assert.equal(mlsNumber("MLS 1234 5678"), "12345678");
  assert.equal(mlsNumber("123"), null);
  assert.equal(mlsNumber("12345678' or 1 eq 1"), null);
});

test("mred: agent IDs compare without the MRD prefix", () => {
  assert.equal(agentId("MRD123456"), "123456");
  assert.equal(agentId(" 123456 "), "123456");
  assert.equal(agentId("ab12"), "AB12");
  assert.equal(agentId(null), "");
});

test("mred: date ranges", () => {
  assert.deepEqual(periodRange("career", "2026-05-10"), { from: null, to: null });
  assert.deepEqual(periodRange("12m", "2026-05-10"), { from: "2025-05-11", to: "2026-05-10" });
  assert.deepEqual(periodRange("12m", "2024-02-29"), { from: "2023-03-01", to: "2024-02-29" });
  assert.deepEqual(periodRange("range", "2026-05-10", "2025-01-01", "2025-12-31"), { from: "2025-01-01", to: "2025-12-31" });
  assert.deepEqual(periodRange("range", "2026-05-10", "2025-01-01"), { from: "2025-01-01", to: null });
  assert.throws(() => periodRange("range", "2026-05-10"));
  assert.throws(() => periodRange("range", "2026-05-10", "2025-12-31", "2025-01-01"));
});

const closed = {
  ListingId: "MRD11223344", StandardStatus: "Closed", CloseDate: "2025-06-30", ClosePrice: 425000.4, MlgCanView: true,
  ListAgentMlsId: "MRD900001", CoListAgentMlsId: null, BuyerAgentMlsId: "MRD900002", CoBuyerAgentMlsId: "",
  StreetNumber: "123", StreetDirPrefix: "N", StreetName: "Example", StreetSuffix: "St", UnitNumber: "2F", City: "Chicago", PostalCode: "60614",
  PropertyType: "Residential", ModificationTimestamp: "2025-07-01T14:00:00.000Z",
};

test("mred: a closed sale to keep", () => {
  const row = saleRow(closed)!;
  assert.equal(row.listingId, "11223344");
  assert.equal(row.closeDate, "2025-06-30");
  assert.equal(row.closePrice, 425000);
  assert.equal(row.listAgentId, "900001");
  assert.equal(row.coListAgentId, null);
  assert.equal(row.buyerAgentId, "900002");
  assert.equal(row.coBuyerAgentId, null);
  assert.equal(row.address, "123 N Example St #2F");
  assert.equal(row.modifiedAt.toISOString(), "2025-07-01T14:00:00.000Z");
});

test("mred: records not to keep", () => {
  assert.equal(saleRow({ ...closed, MlgCanView: false }), null);
  assert.equal(saleRow({ ...closed, StandardStatus: "Active" }), null);
  assert.equal(saleRow({ ...closed, CloseDate: null }), null);
});

test("mred: listing details leave out what MRED didn't send", () => {
  const d = listingDetails({ ...closed, UnparsedAddress: "123 N Example St Unit 2F", BedroomsTotal: 3, ListPrice: "439000", PublicRemarks: "" });
  assert.equal(d.mlsNumber, "11223344");
  assert.equal(d.address, "123 N Example St Unit 2F");
  assert.equal(d.bedrooms, 3);
  assert.equal(d.listPrice, 439000);
  assert.equal("remarks" in d, false);
  assert.equal("yearBuilt" in d, false);
});
