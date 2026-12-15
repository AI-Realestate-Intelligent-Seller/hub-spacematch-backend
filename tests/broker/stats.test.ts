// npm run test:broker — the broker dashboard's numbers (pure).
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDashboard, type DashboardInput } from "../../src/modules/broker/broker.stats.js";

const DAY = 864e5;
const now = Date.UTC(2026, 11, 15, 18); // Tue
const ann = { id: "a", name: "Ann Lee", email: "ann@x", lastLoginAt: now - DAY, onboarded: true };
const bob = { id: "b", name: "Bob Ray", email: "bob@x", lastLoginAt: null, onboarded: false };
const base = (): DashboardInput => ({ now, days: 30, agents: [ann, bob], pendingRequests: 0, listings: [], events: [], leads: [], cmas: [], metrics: [] });
const listing = (id: string, agentEmail: string, status: string, priceCents: number | null, extra: Partial<DashboardInput["listings"][number]> = {}) =>
  ({ id, address: `${id} Main St`, agentEmail, status, priceCents, liveDate: null, createdAt: now - 60 * DAY, updatedAt: now - 60 * DAY, ...extra });

test("empty → zeros, one leaderboard row per agent, 5 weekly buckets for 30 days", () => {
  const d = buildDashboard(base());
  assert.equal(d.kpis.agents, 2);
  assert.equal(d.kpis.activeListings, 0);
  assert.equal(d.leaderboard.length, 2);
  assert.equal(d.weekly.length, 5);
});

test("active listings + volume count Coming soon/Active/Under contract; Closed counts as closed in period", () => {
  const d = buildDashboard({
    ...base(),
    listings: [
      listing("1", "ann@x", "Active", 50_000_000),
      listing("2", "ann@x", "Under contract", 30_000_000),
      listing("3", "bob@x", "Closed", 20_000_000, { updatedAt: now - 3 * DAY }),
      listing("4", "bob@x", "Preparing", 10_000_000),
    ],
  });
  assert.equal(d.kpis.activeListings, 2);
  assert.equal(d.kpis.listVolumeCents, 80_000_000);
  assert.equal(d.kpis.closedListings, 1);
  assert.deepEqual(d.listingsByStatus.find(s => s.status === "Preparing"), { status: "Preparing", count: 1 });
  const annRow = d.leaderboard.find(r => r.agentId === "a")!;
  assert.equal(annRow.activeListings, 2);
  assert.equal(annRow.volumeCents, 80_000_000);
});

test("events outside the period are ignored; showings/feedback/offers counted per agent", () => {
  const d = buildDashboard({
    ...base(),
    listings: [listing("1", "ann@x", "Active", 1)],
    events: [
      { listingId: "1", kind: "showing", title: "Showing", at: now - 2 * DAY },
      { listingId: "1", kind: "showing", title: "Showing", at: now - 40 * DAY },
      { listingId: "1", kind: "feedback", title: "Liked it", at: now - DAY },
      { listingId: "1", kind: "offer", title: "Offer", at: now - DAY },
    ],
  });
  assert.deepEqual([d.kpis.showings, d.kpis.feedback, d.kpis.offers], [1, 1, 1]);
  assert.equal(d.leaderboard.find(r => r.agentId === "a")!.showings, 1);
  assert.equal(d.recentActivity[0]!.agentName, "Ann Lee");
  assert.equal(d.recentActivity.length, 3);
});

test("leads by source, newest week holds this week's leads", () => {
  const d = buildDashboard({
    ...base(),
    leads: [
      { agentEmail: "ann@x", source: "Zillow", at: now - DAY, urgent: true },
      { agentEmail: "bob@x", source: "Zillow", at: now - 2 * DAY, urgent: false },
      { agentEmail: "bob@x", source: "Website", at: now - 20 * DAY, urgent: false },
    ],
  });
  assert.equal(d.kpis.newLeads, 3);
  assert.deepEqual(d.leadsBySource[0], { source: "Zillow", count: 2 });
  assert.equal(d.weekly.at(-1)!.leads >= 1, true);
  assert.equal(d.weekly.reduce((n, w) => n + w.leads, 0), 3);
});

test("days on market averages live listings with a live date", () => {
  const d = buildDashboard({
    ...base(),
    listings: [
      listing("1", "ann@x", "Active", 1, { liveDate: "2026-12-05" }),
      listing("2", "ann@x", "Active", 1, { liveDate: "2026-11-25" }),
      listing("3", "ann@x", "Active", 1),
    ],
  });
  assert.equal(d.kpis.avgDaysOnMarket, 15);
});

test("needs attention: never signed in, not onboarded, pending requests, urgent leads", () => {
  const d = buildDashboard({ ...base(), pendingRequests: 2, leads: [{ agentEmail: "ann@x", source: "Zillow", at: now - DAY, urgent: true }] });
  const texts = d.attention.map(a => a.text).join(" | ");
  assert.match(texts, /2 agents asked to join/);
  assert.match(texts, /Bob Ray hasn't signed in yet/);
  assert.match(texts, /1 new lead needs a call or text/);
});
