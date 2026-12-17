import assert from "node:assert/strict";
import { test } from "node:test";
import { audience, personalReport, type Member, type OwnedInput } from "../../src/modules/morning-report/morning-report.audience.js";
import { reportingSender } from "../../src/modules/morning-report/morning-report.sender.js";

function member(id: string, role: Member["role"], extra: Partial<Member> = {}): Member {
  return { id, name: id, email: id + "@example.org", role, status: "active", brokerId: null, brokerStatus: null, ...extra };
}
const broker = member("broker", "broker");
const agent = member("agent", "agent", { brokerId: broker.id, brokerStatus: "active" });
const pending = member("pending", "agent", { brokerId: broker.id, brokerStatus: "pending" });
const other = member("other", "agent");
const staff = member("ops", "ops");
const guest = member("guest", "guest");
const removed = member("removed", "agent", { brokerId: broker.id, brokerStatus: "active", status: "removed" });
const roster = [broker, agent, pending, other, staff, guest, removed];
const now = Date.UTC(2026, 11, 15, 13);
const owners = new Map(roster.map(m => [m.id, m.email]));
const input: OwnedInput = {
  now, windowStart: now - 86400000, owners: { forms: owners, desk: owners, listings: owners },
  formLeads: roster.map(m => ({ id: m.id, name: m.name, source: "Intake", agentName: "agent", origin: "form", at: now - 1, status: "new", urgent: true })),
  deskLeads: [], trackedLeads: [], changes: [], listings: [],
  missingNumbers: roster.map(m => ({ id: m.id, address: m.id, agentName: m.name })),
  events: roster.map(m => ({ listingId: m.id, address: m.id, title: "Showing", kind: "showing", at: now - 1 })),
};

test("filter ownership before computing totals or prompts, including pending and removed agents", () => {
  assert.deepEqual(audience(roster), [broker, agent, pending, other, staff]);
  assert.throws(() => personalReport(input, guest, roster));
  assert.throws(() => personalReport(input, removed, roster));
  for (const [recipient, expected] of [[agent, [agent]], [broker, [broker, agent]], [staff, roster]] as const) {
    const r = personalReport(input, recipient, roster);
    assert.deepEqual(r.newLeads.map(l => l.id), expected.map(m => m.id));
    assert.deepEqual(r.activity.map(e => e.listingId), expected.map(m => m.id));
    assert.equal(r.counts.needsAttention, expected.length * 2);
  }
});

test("user DM verifies sender, matches email and posts to the opened conversation only", async () => {
  const calls: string[] = [];
  const api = async (_token: string, method: string, body: Record<string, unknown>) => {
    calls.push(method);
    if (method === "auth.test") return { ok: true, user_id: "S", team_id: "T" };
    if (method === "users.list") return { ok: true, members: [
      { id: "S", profile: { email: staff.email } }, { id: "A", profile: { email: agent.email } },
    ] };
    if (method === "conversations.open") {
      assert.equal(body.users, "A");
      return { ok: true, channel: { id: "D" } };
    }
    assert.equal(method, "chat.postMessage");
    assert.equal(body.channel, "D");
    return { ok: true };
  };
  const fake = api as unknown as Parameters<typeof reportingSender>[2];
  await assert.rejects(reportingSender("xoxp-test", undefined, fake));
  await assert.rejects(reportingSender("xoxa-test", staff.email, fake));
  await assert.rejects(reportingSender("xoxp-test", other.email, fake));
  const sender = await reportingSender("xoxp-test", staff.email, fake);
  assert.equal((await sender.send(other.email, "report", [])).ok, false);
  assert.equal((await sender.send(agent.email, "report", [])).ok, true);
  assert.deepEqual(calls.filter(m => m !== "auth.test" && m !== "users.list"), ["conversations.open", "chat.postMessage"]);
});

test("bot token sends from the app: no sender email, and the installer gets a real DM too", async () => {
  const opened: unknown[] = [];
  const api = async (_token: string, method: string, body: Record<string, unknown>) => {
    if (method === "auth.test") return { ok: true, user_id: "B", team_id: "T" };
    if (method === "users.list") return { ok: true, members: [
      { id: "B", is_bot: true, profile: {} }, { id: "S", profile: { email: staff.email } }, { id: "A", profile: { email: agent.email } },
    ] };
    if (method === "conversations.open") { opened.push(body.users); return { ok: true, channel: { id: "D" + String(body.users) } }; }
    assert.equal(method, "chat.postMessage");
    return { ok: true };
  };
  const fake = api as unknown as Parameters<typeof reportingSender>[2];
  const sender = await reportingSender("xoxb-test", undefined, fake);
  assert.equal(sender.bot, true);
  assert.equal((await sender.send(staff.email, "report", [])).ok, true);
  assert.equal((await sender.send(agent.email, "report", [])).ok, true);
  assert.equal((await sender.send(other.email, "report", [])).ok, false);
  assert.deepEqual(opened, ["S", "A"]);
});
