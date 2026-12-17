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

test("report DMs go through Kohda's bot in every workspace, and need at least one", async () => {
  const sent: string[] = [];
  const slack = {
    teams: async () => [null, "T2"],
    find: async (email: string) => (email === agent.email ? { team: "T2", user: "A" } : null),
    dm: async (email: string) => {
      sent.push(email);
      return email === agent.email ? { ok: true as const } : { ok: false as const, reason: "users_not_found" };
    },
  };
  await assert.rejects(reportingSender({ ...slack, teams: async () => [] }));
  const sender = await reportingSender(slack);
  assert.equal(sender.workspaces, 2);
  assert.equal(await sender.matches(agent.email), true);
  assert.equal(await sender.matches(other.email), false);
  assert.deepEqual(await sender.send(agent.email, "report", []), { ok: true });
  assert.deepEqual(await sender.send(other.email, "report", []), { ok: false, reason: "users_not_found" });
  assert.deepEqual(sent, [agent.email, other.email]);
});
