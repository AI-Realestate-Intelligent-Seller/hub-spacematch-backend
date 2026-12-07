// Home "Today" builder against a fake Lofty (no API key, no network, no database).
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildToday, chicagoDayEnd, loftyTime } from "../../src/modules/today/today.lofty.js";

const NOW = Date.parse("2026-12-07T15:00:00Z"); // 9am Chicago
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const v1 = (ms: number) => iso(ms).replace(/\.\d{3}Z$/, "GMT"); // Lofty v1 style

function fakeLofty(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const get = async <T>(path: string): Promise<T> => {
    calls.push(path);
    const hit = Object.entries(routes).find(([k]) => path.startsWith(k));
    return (hit?.[1] ?? {}) as T;
  };
  return { get, calls };
}

test("today: Lofty time formats", () => {
  assert.equal(loftyTime("2026-10-02T17:19:56GMT"), Date.parse("2026-10-02T17:19:56Z"));
  assert.equal(loftyTime("2026-10-02T12:19:56-05:00"), Date.parse("2026-10-02T17:19:56Z"));
  assert.equal(loftyTime(undefined), undefined);
  assert.equal(loftyTime("nonsense"), undefined);
});

test("today: Chicago day ends at local midnight", () => {
  assert.equal(chicagoDayEnd(NOW), Date.parse("2026-12-08T06:00:00Z") - 1); // CST = UTC-6
});

test("today: new leads, follow-ups, appointments, quiet leads", async () => {
  const { get, calls } = fakeLofty({
    "/v1.0/leads?assignedUserId=7&limit": {
      leads: [
        { leadId: 1, firstName: "New", lastName: "Lead", phones: ["3125550100"], assignTime: v1(NOW - 5 * HOUR), stage: "New" },
        { leadId: 2, firstName: "Old", lastName: "Lead", assignTime: v1(NOW - 10 * DAY), stage: "New" },
        { leadId: 3, firstName: "Gone", assignTime: v1(NOW - HOUR), stage: "Deleted" },
      ],
    },
    "/v1.0/leads?assignedUserId=7&stage=Active%20Client": {
      leads: [{ leadId: 4, firstName: "Quiet", lastName: "Client", stage: "Active Client", lastTouch: v1(NOW - 20 * DAY) }],
    },
    "/v2.0/tasks?leadId=1": {
      tasks: [
        { id: 10, type: "Call", content: "Call back\nmore", startAt: iso(NOW + 2 * HOUR) },
        { id: 11, type: "Appointment", content: "Showing", startAt: iso(NOW + DAY) },
        { id: 12, type: "Call", finishFlag: true, startAt: iso(NOW) },
        { id: 13, type: "Call", assignedUserId: 99, startAt: iso(NOW) }, // someone else's
      ],
    },
    "/v2.0/tasks?leadId=4": {
      tasks: [
        { id: 20, type: "Email", endAt: iso(NOW - 2 * DAY) }, // overdue, inside 30 days
        { id: 21, type: "Email", startAt: iso(NOW - 60 * DAY) }, // older than 30 days
        { id: 22, type: "Call", startAt: iso(NOW + 3 * DAY) }, // not due yet
      ],
    },
  });

  const d = await buildToday(get, 7, NOW);
  assert.deepEqual(d.newLeads.map(l => l.leadId), ["1"]);
  assert.equal(d.newLeads[0]!.name, "New Lead");
  assert.deepEqual(d.followUps.map(t => t.id), ["20", "10"]);
  assert.equal(d.followUps[0]!.overdue, true);
  assert.equal(d.followUps[1]!.what, "Call back");
  assert.deepEqual(d.appointments.map(t => t.id), ["11"]);
  assert.equal(d.olderOverdue, 1);
  assert.deepEqual(d.quiet.map(l => l.leadId), ["4"]);
  assert.equal(d.quietCount, 1);
  assert.equal(d.activeLeads, 1);
  // Read-only: only GETs of leads and tasks, never the old lead 2 or deleted lead 3.
  assert.ok(calls.every(c => c.startsWith("/v1.0/leads?") || c.startsWith("/v2.0/tasks?")));
  assert.ok(!calls.some(c => c.includes("leadId=2") || c.includes("leadId=3")));
});

test("today: one lead's tasks failing keeps the rest", async () => {
  const get = async <T>(path: string): Promise<T> => {
    if (path.startsWith("/v2.0/tasks?leadId=1")) throw new Error("boom");
    if (path.includes("stage=Active%20Client")) return { leads: [{ leadId: 1, stage: "Active Client" }, { leadId: 2, stage: "Active Client" }] } as T;
    if (path.startsWith("/v2.0/tasks?leadId=2")) return { tasks: [{ id: 5, type: "Call", startAt: iso(NOW + HOUR) }] } as T;
    return {} as T;
  };
  const d = await buildToday(get, 7, NOW);
  assert.deepEqual(d.followUps.map(t => t.id), ["5"]);
});
