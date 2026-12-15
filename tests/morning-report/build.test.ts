// npm run test:morning-report — the Morning report's pure builder.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReport, chicagoDate, type ReportInput, reportWindow } from "../../src/modules/morning-report/morning-report.build.js";

const now = Date.UTC(2026, 11, 15, 13, 30);
const empty = (): ReportInput => ({ now, windowStart: now - 864e5, trackedLeads: [], deskLeads: [], listings: [], changes: [], events: [], missingNumbers: [] });

test("empty input → zero counts, empty lists, Chicago date", () => {
  const r = buildReport(empty());
  assert.deepEqual(r.counts, { newLeads: 0, newListings: 0, listingChanges: 0, activity: 0, needsAttention: 0 });
  assert.equal(r.newLeads.length + r.newListings.length + r.listingChanges.length + r.activity.length + r.needsAttention.length, 0);
  assert.equal(r.date, "2026-12-15");
});

test("two price changes on one listing → two rows, newest first, as dollars", () => {
  const base = { listingId: "L1", address: "1 Main St", agentName: "Ann", field: "price" as const, source: "agent" };
  const r = buildReport({
    ...empty(),
    changes: [
      { ...base, oldValue: "50000000", newValue: "48000000", at: now - 5e6 },
      { ...base, oldValue: "48000000", newValue: "47000000", at: now - 1e6 },
    ],
  });
  assert.deepEqual(r.listingChanges.map(c => [c.from, c.to]), [["$480,000", "$470,000"], ["$500,000", "$480,000"]]);
  assert.equal(r.counts.listingChanges, 2);
});

test("Lofty lead nobody texted after 30 min → urgent, in needsAttention", () => {
  const r = buildReport({
    ...empty(),
    trackedLeads: [{ id: "t1", name: "Bob", source: "Zillow", agentName: null, createdAt: now - 30 * 60e3, stage: "New Lead", phone: "555", cannotText: false, comms: [], handled: null }],
  });
  assert.equal(r.newLeads[0]!.urgent, true);
  assert.equal(r.newLeads[0]!.status, "Nobody has texted yet");
  assert.deepEqual(r.needsAttention, [{ kind: "lead", id: "t1", label: "Bob", reason: "Nobody has texted yet" }]);
});

test("desk lead to_vet → urgent; booked → not", () => {
  const d = { source: "Peak", leadType: "Seller", createdAt: now - 1e6 };
  const r = buildReport({ ...empty(), deskLeads: [{ ...d, id: "d1", name: "A", stage: "to_vet" }, { ...d, id: "d2", name: "B", stage: "booked" }] });
  assert.deepEqual(r.newLeads.map(l => [l.id, l.origin, l.urgent]), [["d1", "desk", true], ["d2", "desk", false]]);
});

test("listing without this week's numbers → needsAttention listing row", () => {
  const r = buildReport({ ...empty(), missingNumbers: [{ id: "L9", address: "9 Oak Ave", agentName: "Ann" }] });
  assert.deepEqual(r.needsAttention, [{ kind: "listing", id: "L9", label: "9 Oak Ave", reason: "No numbers this week" }]);
});

test("chicagoDate uses Chicago, not UTC", () => assert.equal(chicagoDate(Date.UTC(2026, 11, 15, 4, 0)), "2026-12-14"));

test("Monday report leaves out 'no numbers this week' (the week just started)", () => {
  const monday = Date.UTC(2026, 11, 14, 13, 30);
  const r = buildReport({ ...empty(), now: monday, windowStart: monday - 864e5, missingNumbers: [{ id: "L9", address: "9 Oak Ave", agentName: "Ann" }] });
  assert.deepEqual(r.needsAttention, []);
  assert.equal(r.counts.needsAttention, 0);
});

test("reportWindow: first build is the 24h before now", () => assert.deepEqual(reportWindow(now), { start: now - 864e5, end: now }));
test("reportWindow: a rebuild keeps the saved window", () => {
  const saved = { start: now - 864e5, end: now };
  assert.deepEqual(reportWindow(now + 7 * 36e5, saved), saved);
});
