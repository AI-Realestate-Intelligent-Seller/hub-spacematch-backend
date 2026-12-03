import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPlan } from "../../src/modules/reel-studio/reel-render.js";

const words = Array.from({ length: 60 }, (_, i) => ({ text: `w${i}`, start: i, end: i + 0.8 }));
const clips = [{ duration: 60, words }, { duration: 20, words: [] }];

test("a plan within the cap passes unchanged", () => {
  const r = checkPlan([{ clip: 0, start: 0, end: 20 }, { clip: 1, start: 2, end: 10 }], clips, 30, false);
  assert.deepEqual(r, { segments: [{ clip: 0, start: 0, end: 20 }, { clip: 1, start: 2, end: 10 }] });
});

test("up to 3 s over is trimmed off the end at a word boundary", () => {
  const r = checkPlan([{ clip: 0, start: 0, end: 31.8 }], clips, 30, false);
  assert.ok("segments" in r);
  assert.equal(r.segments[0]!.end, 29.8); // the last word ending before the 30 s cap
});

test("more than 3 s over goes back to the planner with the numbers", () => {
  const r = checkPlan([{ clip: 0, start: 0, end: 40 }], clips, 30, false);
  assert.ok("problem" in r && /40\.0 s but the limit is 30\.0 s/.test(r.problem));
});

test("an end past the clip is clamped and slivers are dropped", () => {
  const r = checkPlan([{ clip: 1, start: 5, end: 25 }, { clip: 1, start: 19.95, end: 20 }], clips, 60, false);
  assert.deepEqual(r, { segments: [{ clip: 1, start: 5, end: 20 }] });
});

test("clip order is enforced unless autoOrder", () => {
  const plan = [{ clip: 1, start: 0, end: 5 }, { clip: 0, start: 0, end: 5 }];
  assert.ok("problem" in checkPlan(plan, clips, 30, false));
  assert.ok("segments" in checkPlan(plan, clips, 30, true));
});

test("planner schema asks for ai placements", async () => {
  const { planJsonSchema } = await import("../../src/modules/reel-studio/reel-render.js");
  const schema = planJsonSchema([]) as { required: string[]; properties: Record<string, unknown> };
  assert.ok(schema.required.includes("placements"));
  assert.ok(schema.properties.placements);
});
