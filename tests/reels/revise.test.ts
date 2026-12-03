import assert from "node:assert/strict";
import { test } from "node:test";
import { templateHtml } from "../../src/modules/reel-studio/reel-catalog.js";
import { NO_EFFECTS } from "../../src/modules/reel-studio/reel-effects.js";
import { acceptEditedEffects } from "../../src/modules/reel-studio/reel-picks.js";
import type { EditEffects, ReelOrder } from "../../src/modules/reel-studio/reel.model.js";
import { actionBody, revisionPatch } from "../../src/modules/reel-studio/reel.service.js";

const timeline = [{ clip: 0, start: 0, end: 4 }, { clip: 0, start: 10, end: 14 }];
const previous: EditEffects = { ...NO_EFFECTS, music: { mood: "upbeat", volume: 0.2 },
  transitions: [{ after: 0, type: "fade", duration: 0.5 }],
  graphics: [
    { clip: 0, start: 1, end: 3, label: "AI card", html: "<div class=\"card\">ai</div>" },
    { clip: 0, start: 11, end: 13, label: "Title card", html: "x", template: "title-card", animation: "pop", fields: { title: "Old" }, source: "pick" },
  ] };

test("acceptEditedEffects rebuilds templates and drops unknown ai graphics", () => {
  const out = acceptEditedEffects({
    graphics: [
      { template: "title-card", animation: "pop", fields: { title: "New" }, clip: 0, start: 1, end: 3, html: "<script>alert(1)</script>" },
      { ref: 0, clip: 0, start: 2, end: 4 },
      { ref: 1, clip: 0, start: 11, end: 13 },
      { ref: 7, clip: 0, start: 11, end: 13 },
    ],
  }, previous, timeline);
  assert.equal(out.graphics.length, 2);
  assert.equal(out.graphics[0]!.html, templateHtml("title-card", { title: "New" }, "pop"));
  assert.equal(out.graphics[0]!.source, "pick");
  assert.equal(out.graphics[1]!.html, previous.graphics[0]!.html);
  assert.equal(out.graphics[1]!.start, 3.1); // moved to 2 s, but waits for the title card (1–3 s) to finish
  assert.equal(out.music.mood, "upbeat");
});

test("rows with outStart are converted to source time", () => {
  const out = acceptEditedEffects({ sfx: [{ sound: "pop", outStart: 5 }] }, previous, timeline);
  assert.deepEqual([out.sfx[0]!.clip, out.sfx[0]!.at], [0, 11.5]);
});

test("unknown sounds and out-of-range transitions are dropped", () => {
  const out = acceptEditedEffects({ sfx: [{ sound: "boom", clip: 0, at: 1 }], transitions: [{ after: 5, type: "fade" }, { after: 0, type: "wipeleft" }] }, previous, timeline);
  assert.equal(out.sfx.length, 0);
  assert.deepEqual(out.transitions.map(t => [t.after, t.type]), [[0, "wipeleft"]]);
});

test("revision body needs a note or effects", () => {
  assert.ok(!actionBody.safeParse({ action: "revision" }).success);
  assert.ok(actionBody.safeParse({ action: "revision", effects: { sfx: [] } }).success);
  assert.ok(actionBody.safeParse({ action: "revision", note: "Cut the intro" }).success);
});

const order = (over: Partial<ReelOrder>): ReelOrder => ({
  id: "o", owner: "a@example.com", agentName: "A", tier: "quick", price: 1200, free: 0, status: "delivered",
  options: {}, clips: [], notes: null, payments: [{ code: "TEST-RS-1", amount: 1200, kind: "order", status: "confirmed", test: true }],
  revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null, timeline, effects: previous,
  version: 1, generation: 1, stage: null, statusNote: null, question: null, answer: null, queuedAt: null, pickedUpAt: null,
  createdAt: new Date(), updatedAt: new Date(), ...over,
});

test("effects revision within allowance queues with kind effects", () => {
  const r = revisionPatch(order({}), { action: "revision", effects: { sfx: [{ sound: "pop", clip: 0, at: 1 }] } }, new Date());
  assert.equal(r.queue, true);
  const rev = r.patch.revisions!.at(-1)!;
  assert.equal(rev.kind, "effects");
  assert.equal(rev.paid, false);
  assert.equal(rev.effects!.sfx[0]!.sound, "pop");
});

test("effects revision beyond allowance waits for payment and keeps effects", () => {
  const r = revisionPatch(order({ revisions: [{ note: "first", paid: false }] }), { action: "revision", note: "Trim the end", effects: { sfx: [{ sound: "pop", clip: 0, at: 1 }] } }, new Date());
  assert.equal(r.queue, false);
  assert.equal(r.patch.status, "revision_payment");
  const rev = r.patch.revisions!.at(-1)!;
  assert.equal(rev.paid, true);
  assert.equal(rev.kind, undefined);
  assert.equal(rev.effects!.sfx.length, 1);
  assert.equal(r.patch.payments!.at(-1)!.kind, "revision");
});

test("review: modal template graphic with a blank required field is dropped", () => {
  const out = acceptEditedEffects({ graphics: [{ template: "title-card", animation: "pop", fields: { title: " " }, clip: 0, start: 1 }] }, previous, timeline);
  assert.equal(out.graphics.length, 0);
});

test("review: modal graphics never overlap on screen", () => {
  const out = acceptEditedEffects({ graphics: [
    { template: "title-card", animation: "pop", fields: { title: "A" }, clip: 0, start: 0.5, end: 3.5 },
    { template: "title-card", animation: "pop", fields: { title: "B" }, clip: 0, start: 1, end: 4 },
  ] }, previous, timeline);
  assert.equal(out.graphics.length, 2);
  assert.ok(out.graphics[1]!.start >= out.graphics[0]!.end + 0.1 - 1e-9, `second card waits for the first, got ${out.graphics[1]!.start}`);
});
