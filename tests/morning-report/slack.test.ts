// npm run test:morning-report — the Slack message and who gets it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReport, type ReportInput } from "../../src/modules/morning-report/morning-report.build.js";
import { deliverSlack, slackMessage } from "../../src/modules/morning-report/morning-report.slack.js";
import type { SlackDelivery } from "../../src/modules/morning-report/morning-report.types.js";

const now = Date.UTC(2026, 11, 15, 13, 30);
const input = (): ReportInput => ({ now, windowStart: now - 864e5, trackedLeads: [], deskLeads: [], listings: [], changes: [], events: [], missingNumbers: [] });
const URL = "https://hub.example/morning-reports/2026-12-15";

test("quiet report → one short line, no section blocks, still a button", () => {
  const m = slackMessage(buildReport(input()), URL);
  assert.equal(m.text, "Quiet night: nothing new since yesterday morning.");
  assert.ok(!JSON.stringify(m.blocks).includes("New leads"));
  assert.ok(JSON.stringify(m.blocks).includes(URL));
});

test("7 new leads → 5 names and +2 more; button links to the report", () => {
  const deskLeads = Array.from({ length: 7 }, (_, i) => ({ id: `d${i}`, name: `Lead${i}`, source: "Peak", leadType: "Seller", stage: "booked", createdAt: now - (i + 1) * 1e5 }));
  const json = JSON.stringify(slackMessage(buildReport({ ...input(), deskLeads }), URL).blocks);
  for (let i = 0; i < 5; i++) assert.ok(json.includes(`Lead${i}`));
  assert.ok(!json.includes("Lead5"));
  assert.ok(json.includes("+2 more"));
  assert.ok(json.includes(URL));
});

type Res = { ok: true } | { ok: false; reason: string };
/** A fake store with the same rule as the database claim: only emails not yet claimed (or failed) can be claimed. */
const fake = (initial: Record<string, SlackDelivery>, answers: Record<string, Res> = {}) => {
  const state: Record<string, SlackDelivery> = { ...initial };
  const calls: string[] = [];
  const recorded: string[] = [];
  return {
    state, calls, recorded,
    claim: async (email: string) => {
      const cur = state[email];
      if (cur && cur.state !== "failed") return false;
      state[email] = { state: "sending", at: "t" };
      return true;
    },
    send: async (email: string) => (calls.push(email), answers[email] ?? { ok: true as const }),
    record: async (email: string, d: SlackDelivery) => void (recorded.push(email), (state[email] = d)),
  };
};

test("already sent or being sent → not sent again", async () => {
  const f = fake({ "a@x": { state: "sent", at: "t" }, "s@x": { state: "sending", at: "t" } });
  await deliverSlack(["a@x", "s@x", "b@x"], f);
  assert.deepEqual(f.calls, ["b@x"]);
  assert.equal(f.state["b@x"]!.state, "sent");
});

test("each result is saved right after its send", async () => {
  const f = fake({});
  const order: string[] = [];
  await deliverSlack(["a@x", "b@x"], { ...f, send: async e => (order.push(`send ${e}`), { ok: true }), record: async (e, d) => void (order.push(`record ${e}`), (f.state[e] = d)) });
  assert.deepEqual(order, ["send a@x", "record a@x", "send b@x", "record b@x"]);
});

test("two runs at once → each person DM'd once", async () => {
  const f = fake({});
  await Promise.all([deliverSlack(["a@x", "b@x"], f), deliverSlack(["a@x", "b@x"], f)]);
  assert.deepEqual([...f.calls].sort(), ["a@x", "b@x"]);
});

test("users_not_found and not_configured → skipped; ratelimited → failed", async () => {
  const f = fake({}, { "a@x": { ok: false, reason: "users_not_found" }, "b@x": { ok: false, reason: "not_configured" }, "c@x": { ok: false, reason: "ratelimited" } });
  const out = await deliverSlack(["a@x", "b@x", "c@x"], f);
  assert.deepEqual([out["a@x"]!.state, out["b@x"]!.state, out["c@x"]!.state], ["skipped", "skipped", "failed"]);
  assert.equal(out["c@x"]!.reason, "ratelimited");
});

test("failed on an earlier run → tried again", async () => {
  const f = fake({ "c@x": { state: "failed", at: "t", reason: "ratelimited" } });
  await deliverSlack(["c@x"], f);
  assert.deepEqual(f.calls, ["c@x"]);
  assert.equal(f.state["c@x"]!.state, "sent");
});

test("form leads, offer and price decisions share the report breakdowns with Slack", async () => {
  const { insights } = await import("../../src/modules/morning-report/morning-report.insights.js");
  const listing = { listingId: "l", address: "1 Main", agentName: "Alex", at: now - 100 };
  const r = buildReport({
    ...input(),
    formLeads: [{ id: "f", origin: "form", name: "Lee <@all>", source: "Seller Intake", agentName: "Alex", at: now - 10, status: "new", urgent: true }],
    events: [1, 2].map(i => ({ ...listing, kind: "offer", title: "Offer " + i })),
    changes: [{ ...listing, field: "price", oldValue: "50000000", newValue: "49000000", source: "agent" }],
  });
  const info = insights(r);
  assert.equal(info.properties, 1);
  assert.deepEqual(info.activity, [{ label: "Offers", count: 2 }]);
  assert.equal(info.urgent, 1);
  assert.equal(info.decisions.length, 3);
  assert.equal(info.decisions[1]?.path, "/inbox");
  const json = JSON.stringify(slackMessage(r, URL).blocks);
  for (const d of info.decisions) assert.ok(json.includes(d.question));
  for (const part of ["Seller Intake", "▰", "$490,000", "&lt;@all&gt;", URL]) assert.ok(json.includes(part));
});
