// npm run test:calendar — what the Hub copies into someone's Google Calendar, and how each run brings it up to date.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chicagoMs, fingerprint, hubItems, planSync, type Prior } from "../../src/modules/calendar/calendar.service.js";

const DAY = 86_400_000;
const appt = (id: string, stage: string, apptStart?: number, extra: Record<string, unknown> = {}) =>
  ({ id, stage, data: { name: "Maria Lopez", phone: "773-555-0100", apptStart, apptMinutes: 30, apptKind: "phone", ...extra } });
const house = { id: "oh1", address: "12 W Elm St, Chicago", date: "2026-07-04", start: "13:00", end: "15:00", notes: "Bring signs" };

test("Chicago wall-clock times become the right instant (summer CDT and winter CST)", () => {
  assert.equal(new Date(chicagoMs("2026-07-04", "13:00")).toISOString(), "2026-07-04T18:00:00.000Z");
  assert.equal(new Date(chicagoMs("2026-12-18", "09:30")).toISOString(), "2026-12-18T15:30:00.000Z");
});

test("only booked or accepted appointments with a time are copied, plus open houses", () => {
  const t = Date.UTC(2026, 11, 18, 15, 0);
  const items = hubItems([appt("a1", "accepted", t), appt("a2", "booked", t), appt("a3", "done", t), appt("a4", "closed", t), appt("a5", "accepted")], [house]);
  assert.deepEqual(items.map(i => `${i.source}:${i.sourceId}`), ["appointment:a1", "appointment:a2", "open_house:oh1"]);
  const a1 = items[0]!;
  assert.equal(a1.body.summary, "Phone call: Maria Lopez");
  assert.equal(a1.body.start.dateTime, "2026-12-18T15:00:00.000Z");
  assert.equal(a1.body.end.dateTime, "2026-12-18T15:30:00.000Z");
  assert.match(a1.body.description ?? "", /Phone: 773-555-0100/);
  assert.deepEqual(a1.body.extendedProperties, { private: { hub: "spacematch", source: "appointment", id: "a1" } });
  assert.match(items[1]!.body.description ?? "", /Waiting for you to accept/);
  const oh = items[2]!;
  assert.equal(oh.body.summary, "Open house: 12 W Elm St, Chicago");
  assert.deepEqual(oh.body.start, { dateTime: "2026-07-04T13:00:00", timeZone: "America/Chicago" });
  assert.equal(oh.startsAt, chicagoMs("2026-07-04", "13:00"));
});

test("a malformed open house time is skipped, never sent to Google", () => {
  assert.deepEqual(hubItems([], [{ ...house, start: "1pm" }]), []);
});

test("each run adds new items, replaces changed ones, removes future copies of what's gone, forgets the past", () => {
  const now = Date.UTC(2026, 11, 18);
  const [keep, change, add] = hubItems([appt("keep", "accepted", now + DAY), appt("change", "accepted", now + 2 * DAY), appt("add", "booked", now + 3 * DAY)], []);
  const prior = (id: string, fp: string, startsAt: number): Prior => ({ id: `row-${id}`, source: "appointment", sourceId: id, googleEventId: `g-${id}`, fingerprint: fp, startsAt: new Date(startsAt) });
  const plan = planSync([keep!, change!, add!], [
    prior("keep", fingerprint(keep!.body), now + DAY),
    prior("change", "old-fingerprint", now + 2 * DAY),
    prior("cancelled", "x", now + 5 * DAY), // declined / reassigned, still ahead: remove from the calendar
    prior("past", "x", now - DAY), // already happened: leave the event, forget the link
  ], now);
  assert.deepEqual(plan.add.map(i => i.sourceId), ["add"]);
  assert.deepEqual(plan.replace.map(r => r.item.sourceId), ["change"]);
  assert.deepEqual(plan.remove.map(p => p.sourceId), ["cancelled"]);
  assert.deepEqual(plan.forget.map(p => p.sourceId), ["past"]);
});
