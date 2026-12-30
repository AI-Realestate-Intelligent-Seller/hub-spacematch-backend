import assert from "node:assert/strict";
import { test } from "node:test";
import { dateTicks, deskTasks } from "../../src/modules/launch-desk/launch-desk.rules.js";

const base = { status: "Preparing", mlsNumber: null, mlsStatus: null, liveDate: null, tanAt: null, copy: {} };
const TODAY = "2026-12-30";
const keys = (t: { key: string; ready: boolean }[]) => t.map(x => `${x.key}:${x.ready}`);

test("a new listing waits on the agent", () => {
  const t = deskTasks(base, 0, TODAY);
  assert.deepEqual(keys(t), ["mls:false", "tan:false"]);
  assert.equal(t[0]!.why, "Waiting on the agent: photos + approved copy");
});

test("photos and approved copy make MLS and TAN ready", () => {
  assert.deepEqual(keys(deskTasks({ ...base, copy: { remarks: "x", approvedAt: "2026-12-29" } }, 3, TODAY)), ["mls:true", "tan:true"]);
});

test("a live listing without an MLS # only needs the number", () => {
  assert.deepEqual(keys(deskTasks({ ...base, status: "Active" }, 0, TODAY)), ["mls:true"]);
});

test("a private entry switches to Active on the live date", () => {
  const l = { ...base, mlsNumber: "12345678", mlsStatus: "Private", tanAt: new Date(), liveDate: "2026-12-31" };
  assert.deepEqual(keys(deskTasks(l, 1, TODAY)), ["active:false"]);
  assert.deepEqual(keys(deskTasks(l, 1, "2026-12-31")), ["active:true"]);
  assert.deepEqual(deskTasks({ ...l, mlsStatus: "Active" }, 1, "2026-12-31"), []);
});

test("Day 7, Day 14 and Open house tick by date", () => {
  const ticks = (liveDate: string, status = "Active", held = false) => dateTicks({ status, liveDate }, TODAY, held).map(t => t.key);
  assert.deepEqual(ticks("2026-12-24"), []);
  assert.deepEqual(ticks("2026-12-23"), ["day7"]);
  assert.deepEqual(ticks("2026-12-16", "Under contract"), ["day7", "day14"]);
  assert.deepEqual(ticks("2026-12-01", "Coming soon"), []);
  assert.deepEqual(ticks("2026-12-30", "Active", true), ["openHouse"]);
});
