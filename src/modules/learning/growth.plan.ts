// Copy of frontend/convex/growthPlan.ts. Keep the two in step.
// Pure 90-day plan math shared by the backend (Monday email, staff views) and the page/Home card. No db.
import { type AutoKey, GROWTH_TASK_IDS, GROWTH_WEEKS, type GrowthItem } from "./growth.defs.js";

export const DAY = 864e5;
export const PLAN_DAYS = 90;
// The plan became a Home card on 2026-11-26. Agents who signed in before that start day 1 then,
// not on their first login weeks ago (they never saw it). Chicago midnight, Nov 26 2026.
export const PLAN_LAUNCH = Date.UTC(2026, 10, 26, 6);

export type AutoState = Partial<Record<AutoKey, { done: boolean; note: string }>>;

// Day 1 = first login (or launch day for earlier agents). A saved startedAt (first checkbox) wins so
// the 4 people who started before the upgrade keep their own day count.
export function planStart(startedAt: number | null | undefined, firstLogin: number | null | undefined) {
  if (startedAt) return startedAt;
  return Math.max(firstLogin ?? Date.now(), PLAN_LAUNCH);
}

export type PlanItem = GrowthItem & { done: boolean; autoNote?: string; byHub: boolean };

export function computePlan(stored: string[], auto: AutoState, start: number, now = Date.now()) {
  const storedSet = new Set(stored);
  const day = Math.max(1, Math.floor((now - start) / DAY) + 1);
  const week = Math.min(GROWTH_WEEKS.length, Math.ceil(day / 7));
  const mark = (it: GrowthItem): PlanItem => {
    const a = it.auto ? auto[it.auto] : undefined;
    const byHub = !!a?.done;
    return { ...it, done: storedSet.has(it.id) || byHub, byHub, autoNote: a?.note };
  };
  const weeks = GROWTH_WEEKS.map((w, i) => ({
    n: i + 1,
    title: w.title,
    level: w.level,
    levelTitle: w.levelTitle,
    items: w.items.map(mark),
  }));
  const tasks = weeks.flatMap(w => w.items.filter(i => !i.milestone).map(i => ({ ...i, week: w.n })));
  const doneIds = tasks.filter(t => t.done).map(t => t.id);
  const thisWeek = weeks[week - 1]!; // week is clamped to 1..GROWTH_WEEKS.length
  const open = tasks.filter(t => !t.done);
  const earlierOpen = open.filter(t => t.week < week);
  const next = open.find(t => t.week === week) ?? earlierOpen[0] ?? open[0] ?? null;
  const tasksDone = doneIds.length;
  const total = GROWTH_TASK_IDS.length;
  return {
    start,
    day,
    week,
    weeks,
    thisWeek,
    weekLeft: thisWeek.items.filter(i => !i.milestone && !i.done).length,
    earlierOpen,
    next,
    tasksDone,
    total,
    allDone: tasksDone >= total,
    // The Home card shows for the first 90 days, until every task is done.
    active: day <= PLAN_DAYS && tasksDone < total,
  };
}
export type Plan = ReturnType<typeof computePlan>;

export type HelpMark = { id: string; by: string; byName: string; at: number };

// One checkbox change. Only `id` moves; every other saved check is kept as-is (progress safety).
// helper = staff doing it in Help mode (marks "done by"); null = the agent themself.
export function applyCheck(done: string[], helped: HelpMark[] | undefined, id: string, on: boolean, helper: Omit<HelpMark, "id"> | null) {
  const set = new Set(done);
  if (on) set.add(id);
  else set.delete(id);
  const others = (helped ?? []).filter(h => h.id !== id);
  const own = (helped ?? []).filter(h => h.id === id);
  // Unchecked → no "done by" mark. Checked by staff → their mark. Checked by the agent → keep any mark.
  const marks = !on ? others : helper ? [...others, { id, ...helper }] : [...others, ...own];
  return { done: [...set], helped: marks };
}
