// npm run test:morning-report — the Slack message and who gets it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReport, type ReportInput } from "../../src/modules/morning-report/morning-report.build.js";
import { deliverSlack, slackMessage } from "../../src/modules/morning-report/morning-report.slack.js";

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
const fake = (answers: Record<string, Res>) => {
  const calls: string[] = [];
  return { calls, send: async (email: string) => (calls.push(email), answers[email] ?? { ok: true as const }) };
};

test("already sent → not sent again", async () => {
  const f = fake({});
  const out = await deliverSlack({ slack: { "a@x": { state: "sent", at: "t" } } }, ["a@x", "b@x"], f.send);
  assert.deepEqual(f.calls, ["b@x"]);
  assert.equal(out["a@x"]!.state, "sent");
  assert.equal(out["b@x"]!.state, "sent");
});

test("users_not_found and not_configured → skipped; ratelimited → failed", async () => {
  const f = fake({ "a@x": { ok: false, reason: "users_not_found" }, "b@x": { ok: false, reason: "not_configured" }, "c@x": { ok: false, reason: "ratelimited" } });
  const out = await deliverSlack({ slack: {} }, ["a@x", "b@x", "c@x"], f.send);
  assert.deepEqual([out["a@x"]!.state, out["b@x"]!.state, out["c@x"]!.state], ["skipped", "skipped", "failed"]);
  assert.equal(out["c@x"]!.reason, "ratelimited");
});

test("failed on an earlier run → tried again", async () => {
  const f = fake({});
  const out = await deliverSlack({ slack: { "c@x": { state: "failed", at: "t", reason: "ratelimited" } } }, ["c@x"], f.send);
  assert.deepEqual(f.calls, ["c@x"]);
  assert.equal(out["c@x"]!.state, "sent");
});
