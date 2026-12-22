// 90-day plan upgrade: plan math, safe checkbox changes, and the backend/frontend copies staying in step.
// Run: npx tsx --test tests/learning/growth-plan.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GROWTH_ITEM_IDS, GROWTH_LEVELS, GROWTH_TASK_IDS, GROWTH_WEEKS } from "../../src/modules/learning/growth.defs.js";
import { applyCheck, computePlan, DAY, PLAN_LAUNCH, planStart } from "../../src/modules/learning/growth.plan.js";

const start = Date.UTC(2027, 0, 4, 6); // a Monday, Chicago midnight
const at = (day: number) => start + (day - 1) * DAY + 3600_000;

test("item ids are the progress keys: none renamed or dropped by the upgrade", () => {
  // The ids saved before the upgrade (l1-1 … l3-17 plus l1-muse) must all still exist.
  const old = [
    ...Array.from({ length: 19 }, (_, i) => `l1-${i + 1}`), "l1-muse",
    ...Array.from({ length: 17 }, (_, i) => `l2-${i + 1}`),
    ...Array.from({ length: 17 }, (_, i) => `l3-${i + 1}`),
  ];
  for (const id of old) assert.ok(GROWTH_ITEM_IDS.includes(id), `missing ${id}`);
  assert.equal(new Set(GROWTH_ITEM_IDS).size, GROWTH_ITEM_IDS.length, "duplicate ids");
  assert.equal(GROWTH_WEEKS.length, 12);
  // The three "Level N is complete" rows are milestones, not tasks.
  assert.deepEqual(GROWTH_ITEM_IDS.filter(id => !GROWTH_TASK_IDS.includes(id)), ["l1-19", "l2-17", "l3-17"]);
});

test("every task button goes to a Hub page, the Growth Score card or a web link", () => {
  for (const l of GROWTH_LEVELS)
    for (const w of l.weeks)
      for (const it of w.items)
        if (it.button) assert.match(it.button.to, /^(\/[a-z-]+|#score|https:\/\/)/, it.id);
});

test("day 1 is the account's start, clamped to the plan launch", () => {
  assert.equal(planStart(null, PLAN_LAUNCH - 30 * DAY), PLAN_LAUNCH); // older accounts start on launch day
  assert.equal(planStart(null, PLAN_LAUNCH + 5 * DAY), PLAN_LAUNCH + 5 * DAY);
  assert.equal(planStart(start, PLAN_LAUNCH + 99 * DAY), start); // a saved start always wins
});

test("the plan opens on the right week and counts only tasks", () => {
  const p1 = computePlan([], {}, start, at(1));
  assert.equal(p1.day, 1);
  assert.equal(p1.week, 1);
  assert.equal(p1.total, GROWTH_TASK_IDS.length);
  assert.equal(p1.next?.id, "l1-1");
  assert.equal(p1.active, true);

  const p15 = computePlan(["l1-1"], {}, start, at(15));
  assert.equal(p15.week, 3);
  assert.ok(p15.earlierOpen.some(t => t.id === "l1-2"), "week 1 leftovers show as earlier");
  assert.equal(p15.next?.week, 3, "next task is from this week first");

  const late = computePlan([], {}, start, at(200));
  assert.equal(late.week, 12, "week never runs past 12");
  assert.equal(late.active, false, "Home card stops after 90 days");

  // A checked milestone does not count as a task.
  assert.equal(computePlan(["l1-19"], {}, start, at(1)).tasksDone, 0);
});

test("auto-checks mark tasks done without being stored", () => {
  const p = computePlan([], { gbp: { done: true, note: "Google Business Profile connected" }, reviews_sent: { done: false, note: "2 of 5 review requests sent" } }, start, at(1));
  const items = p.weeks.flatMap(w => w.items);
  const gbp = items.find(i => i.id === "l1-2")!;
  assert.equal(gbp.done, true);
  assert.equal(gbp.byHub, true);
  const sent = items.find(i => i.id === "l1-7")!;
  assert.equal(sent.done, false);
  assert.equal(sent.autoNote, "2 of 5 review requests sent");
  assert.equal(p.tasksDone, 1);
});

test("a checkbox change moves only that id and keeps staff marks right", () => {
  const helper = { by: "ops@x.com", byName: "Cris", at: 1 };
  // Staff checks l1-2 for the agent: marked "done by Cris".
  let s = applyCheck(["l1-1"], [], "l1-2", true, helper);
  assert.deepEqual(s.done.sort(), ["l1-1", "l1-2"]);
  assert.deepEqual(s.helped.map(h => [h.id, h.byName]), [["l1-2", "Cris"]]);
  // The agent checks another task: the earlier staff mark stays.
  s = applyCheck(s.done, s.helped, "l1-3", true, null);
  assert.deepEqual(s.helped.map(h => h.id), ["l1-2"]);
  // Unchecking drops the mark for that task only.
  s = applyCheck(s.done, s.helped, "l1-2", false, null);
  assert.deepEqual(s.done.sort(), ["l1-1", "l1-3"]);
  assert.deepEqual(s.helped, []);
});

test("backend and frontend copies of the plan files match", () => {
  const strip = (s: string) => s.replace(/^\/\/ Copy of frontend\/convex\/[^\n]*\n/, "").replace('"./growth.defs.js"', '"./growthDefs"');
  const pairs: [string, string][] = [
    ["src/modules/learning/growth.defs.ts", "../frontend/convex/growthDefs.ts"],
    ["src/modules/learning/growth.plan.ts", "../frontend/convex/growthPlan.ts"],
  ];
  for (const [b, f] of pairs) assert.equal(strip(readFileSync(b, "utf8")), readFileSync(f, "utf8"), `${b} differs from ${f}`);
});
