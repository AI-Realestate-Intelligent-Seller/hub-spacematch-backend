import assert from "node:assert/strict";
import { test } from "node:test";
import { templateHtml } from "../../src/modules/reel-studio/reel-catalog.js";
import { NO_EFFECTS } from "../../src/modules/reel-studio/reel-effects.js";
import { aiPicks, effectPicksSchema, mergeEffects, resolvePicks } from "../../src/modules/reel-studio/reel-picks.js";
import type { EditEffects, EffectPick } from "../../src/modules/reel-studio/reel.model.js";

const segs = [{ clip: 0, start: 0, end: 4 }, { clip: 0, start: 10, end: 14 }, { clip: 1, start: 2, end: 6 }];
const card = (placement: EffectPick["placement"], extra: Partial<Extract<EffectPick, { kind: "graphic" }>> = {}): EffectPick =>
  ({ kind: "graphic", template: "name-card", animation: "pop", fields: { name: "Mike" }, placement, ...extra });

test("start places graphic 0.3s into first segment", () => {
  const { effects } = resolvePicks([card({ at: "start" })], segs);
  const g = effects.graphics[0]!;
  assert.equal(g.clip, 0);
  assert.equal(g.start, 0.3);
  assert.equal(g.source, "pick");
  assert.equal(g.template, "name-card");
  assert.equal(g.html, templateHtml("name-card", { name: "Mike" }, "pop"));
});

test("end places graphic seconds before last end", () => {
  const g = resolvePicks([card({ at: "end" }, { seconds: 3 })], segs).effects.graphics[0]!;
  assert.deepEqual([g.clip, g.start, g.end], [1, 3, 6]);
});

test("between transition on every join", () => {
  const { effects } = resolvePicks([{ kind: "transition", style: "slideleft", placement: { at: "between" } }], segs);
  assert.deepEqual(effects.transitions.map(t => [t.after, t.type, t.source]), [[0, "slideleft", "pick"], [1, "slideleft", "pick"]]);
});

test("between graphic at each new clip or scene (a 6 s skip counts), not at jump cuts", () => {
  const gs = resolvePicks([card({ at: "between" })], segs).effects.graphics;
  assert.deepEqual(gs.map(g => [g.clip, g.start]), [[0, 10.3], [1, 2.3]]);
});

test("custom pick in a cut-out moment snaps and notes", () => {
  const { effects, notes } = resolvePicks([{ kind: "zoom", style: "push", strength: "medium", placement: { at: "custom", clip: 0, t: 7 } }], segs);
  const z = effects.zooms[0]!;
  assert.equal(z.clip, 0);
  assert.ok(z.start >= 0 && z.start <= 4, `snapped into the first kept part, got ${z.start}`);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /moved to 0:0\d because 0:07 was trimmed/);
});

test("custom pick on a kept moment stays put without a note", () => {
  const { effects, notes } = resolvePicks([{ kind: "sfx", sound: "pop", placement: { at: "custom", clip: 0, t: 11 } }], segs);
  assert.deepEqual([effects.sfx[0]!.clip, effects.sfx[0]!.at], [0, 11]);
  assert.equal(notes.length, 0);
});

test("zoom strength maps to scale", () => {
  const z = resolvePicks([{ kind: "zoom", style: "punch", strength: "strong", placement: { at: "start" } }], segs).effects.zooms[0]!;
  assert.equal(z.scale, 1.25);
  assert.equal(z.style, "punch");
});

test("overlapping graphics are pushed later, dropped with note when no room", () => {
  const two = [card({ at: "start" }, { seconds: 3 }), card({ at: "start" }, { seconds: 3 })];
  const gs = resolvePicks(two, segs).effects.graphics;
  assert.equal(gs.length, 2);
  assert.ok(gs[1]!.start >= gs[0]!.end + 0.1 - 1e-9, "second starts after the first ends");
  const tiny = resolvePicks(two, [{ clip: 0, start: 0, end: 4 }]);
  assert.equal(tiny.effects.graphics.length, 1);
  assert.equal(tiny.notes.length, 1);
});

test("between on a single segment", () => {
  const r = resolvePicks([{ kind: "transition", style: "fade", placement: { at: "between" } }, card({ at: "between" })], [{ clip: 0, start: 0, end: 8 }]);
  assert.equal(r.effects.transitions.length, 0);
  assert.equal(r.effects.graphics.length, 0);
  assert.equal(r.notes.length, 2); // the transition and the card each say why
});

test("transitions at start or end are skipped with a note", () => {
  const r = resolvePicks([{ kind: "transition", style: "fade", placement: { at: "start" } }], segs);
  assert.equal(r.effects.transitions.length, 0);
  assert.match(r.notes[0]!, /between clips/);
});

test("ai placements are used, missing ones fall back to a spot chosen by code", () => {
  const picks: EffectPick[] = [card({ at: "ai" }), { kind: "sfx", sound: "chime", placement: { at: "ai" } }];
  assert.equal(aiPicks(picks).length, 2);
  const r = resolvePicks(picks, segs, [{ pick: 0, clip: 0, at: 11 }]);
  assert.deepEqual([r.effects.graphics[0]!.clip, r.effects.graphics[0]!.start], [0, 11]);
  assert.deepEqual(r.effects.sfx.map(s => [s.clip, s.sound]), [[0, "chime"]]); // the first new scene (0:10 in clip 0)
  assert.equal(r.notes.length, 0);
});

test("sound on a pick adds sfx at its start", () => {
  const r = resolvePicks([card({ at: "start" }, { sound: "whoosh" })], segs);
  assert.deepEqual(r.effects.sfx.map(s => [s.clip, s.at, s.sound]), [[0, 0.3, "whoosh"]]);
});

test("mergeEffects: pick wins same join, ai graphic overlapping a pick graphic is dropped, music comes from ai", () => {
  const picked: EditEffects = { ...NO_EFFECTS, transitions: [{ after: 0, type: "fade", duration: 0.5, source: "pick" }],
    graphics: [{ clip: 0, start: 1, end: 4, label: "card", html: "<div></div>", source: "pick" }] };
  const ai: EditEffects = { ...NO_EFFECTS, music: { mood: "upbeat", volume: 0.2 },
    transitions: [{ after: 0, type: "wipeleft", duration: 0.5 }, { after: 1, type: "wipeleft", duration: 0.5 }],
    graphics: [{ clip: 0, start: 2, end: 5, label: "ai", html: "<div></div>" }, { clip: 0, start: 11, end: 13, label: "ai2", html: "<div></div>" }] };
  const m = mergeEffects(picked, ai);
  assert.deepEqual(m.transitions.map(t => [t.after, t.type]), [[0, "fade"], [1, "wipeleft"]]);
  assert.deepEqual(m.graphics.map(g => g.label), ["card", "ai2"]);
  assert.equal(m.graphics[1]!.source, "ai");
  assert.equal(m.music.mood, "upbeat");
});

test("effectPicksSchema rejects over-long fields, unknown fields and templates, and more than 20 picks", () => {
  assert.ok(effectPicksSchema.safeParse([card({ at: "start" })]).success);
  assert.ok(!effectPicksSchema.safeParse([card({ at: "start" }, { fields: { name: "x".repeat(41) } })]).success);
  assert.ok(!effectPicksSchema.safeParse([card({ at: "start" }, { fields: { evil: "<b>" } })]).success);
  assert.ok(!effectPicksSchema.safeParse([card({ at: "start" }, { template: "nope" })]).success);
  assert.ok(!effectPicksSchema.safeParse([{ kind: "sfx", sound: "boom", placement: { at: "start" } }]).success);
  assert.ok(!effectPicksSchema.safeParse(Array.from({ length: 21 }, () => ({ kind: "sfx", sound: "pop", placement: { at: "start" } }))).success);
});

test("outToSource inverts the cut with transitions", async () => {
  const { outToSource } = await import("../../src/modules/reel-studio/reel-picks.js");
  const timeline = [{ clip: 0, start: 0, end: 4 }, { clip: 0, start: 10, end: 14 }];
  const fx: EditEffects = { ...NO_EFFECTS, transitions: [{ after: 0, type: "fade", duration: 0.5 }] };
  assert.deepEqual(outToSource(timeline, fx, 5), { clip: 0, t: 11.5 });
  assert.deepEqual(outToSource(timeline, fx, 1), { clip: 0, t: 1 });
  assert.deepEqual(outToSource(timeline, fx, 99), { clip: 0, t: 14 });
});

test("effectsForEditor marks ai graphics not editable and sorts by reel time", async () => {
  const { effectsForEditor } = await import("../../src/modules/reel-studio/reel-picks.js");
  const timeline = [{ clip: 0, start: 0, end: 4 }, { clip: 0, start: 10, end: 14 }];
  const fx: EditEffects = { ...NO_EFFECTS,
    graphics: [
      { clip: 0, start: 11, end: 13, label: "AI card", html: "<div></div>" },
      { clip: 0, start: 1, end: 3, label: "Title card", html: "<div></div>", template: "title-card", animation: "pop", fields: { title: "Hi" }, source: "pick" },
      { clip: 0, start: 6, end: 8, label: "Cut out", html: "<div></div>" },
    ],
    sfx: [{ clip: 0, at: 2, sound: "pop" }] };
  const rows = effectsForEditor(fx, timeline);
  assert.deepEqual(rows.map(r => [r.id, r.outStart, r.editable]), [["graphic:1", 1, true], ["sfx:0", 2, true], ["graphic:0", 5, false]]);
});

test("cutJoins lists where each join falls in reel time", async () => {
  const { cutJoins } = await import("../../src/modules/reel-studio/reel-picks.js");
  const timeline = [{ clip: 0, start: 0, end: 4 }, { clip: 0, start: 10, end: 14 }, { clip: 1, start: 0, end: 2 }];
  assert.deepEqual(cutJoins({ ...NO_EFFECTS, transitions: [{ after: 0, type: "fade", duration: 0.5 }] }, timeline), [3.5, 7.5]);
});

// ---------- Final review fixes ----------

test("review: blank required template field is rejected; optional may be blank", () => {
  assert.ok(!effectPicksSchema.safeParse([card({ at: "start" }, { fields: {} })]).success);
  assert.ok(!effectPicksSchema.safeParse([card({ at: "start" }, { fields: { name: "  " } })]).success);
  assert.ok(effectPicksSchema.safeParse([card({ at: "start" }, { fields: { name: "Mike", role: "" } })]).success);
});

test("review: animation must be one the template lists", () => {
  assert.ok(!effectPicksSchema.safeParse([{ kind: "graphic", template: "step-list", animation: "in-right", fields: { steps: "A|B" }, placement: { at: "start" } }]).success);
});

test("review: an end card fits even when the last part is shorter than the card", () => {
  const r = resolvePicks([card({ at: "end" }, { seconds: 3 })], [{ clip: 0, start: 0, end: 10 }, { clip: 1, start: 0, end: 2 }]);
  assert.equal(r.effects.graphics.length, 1);
  assert.deepEqual([r.effects.graphics[0]!.clip, r.effects.graphics[0]!.start], [0, 9]);
  assert.equal(r.notes.length, 0);
});

test("review: ai sfx echoing a pick sfx is not doubled", () => {
  const picked: EditEffects = { ...NO_EFFECTS, sfx: [{ clip: 0, at: 1, sound: "pop", source: "pick" }] };
  const ai: EditEffects = { ...NO_EFFECTS, sfx: [{ clip: 0, at: 1.1, sound: "pop" }, { clip: 0, at: 5, sound: "pop" }] };
  assert.deepEqual(mergeEffects(picked, ai).sfx.map(s => s.at), [1, 5]);
});

test("review: transitions re-anchor to the new cut by the part they leave", async () => {
  const { reanchorTransitions } = await import("../../src/modules/reel-studio/reel-picks.js");
  const oldCut = [{ clip: 0, start: 0, end: 4 }, { clip: 0, start: 10, end: 14 }, { clip: 1, start: 2, end: 6 }];
  const newCut = [{ clip: 0, start: 10, end: 14 }, { clip: 1, start: 2, end: 6 }];
  const r = reanchorTransitions([{ after: 0, type: "fade", duration: 0.5 }, { after: 1, type: "slideleft", duration: 0.5 }], oldCut, newCut);
  assert.deepEqual(r.transitions.map(t => [t.after, t.type]), [[0, "slideleft"]]);
  assert.equal(r.notes.length, 1);
});

test("review: spaceGraphics pushes overlapping cards and drops what doesn't fit", async () => {
  const { spaceGraphics } = await import("../../src/modules/reel-studio/reel-picks.js");
  const g = (start: number, label: string) => ({ clip: 0, start, end: start + 3, label, html: "<div></div>" });
  const r = spaceGraphics([g(1, "a"), g(2, "b"), g(7.5, "c")], [{ clip: 0, start: 0, end: 10 }]);
  assert.deepEqual(r.graphics.map(x => [x.label, x.start]), [["a", 1], ["b", 4.1]]);
  assert.equal(r.notes.length, 1);
});

test("review: a note revision after an effects revision keeps the agent's removals", async () => {
  const { agentEffects } = await import("../../src/modules/reel-studio/reel-picks.js");
  const picks = [card({ at: "start" })];
  const saved: EditEffects = { ...NO_EFFECTS, sfx: [{ clip: 0, at: 1, sound: "chime", source: "pick" }, { clip: 0, at: 2, sound: "pop", source: "ai" }] };
  const r = agentEffects({ timeline: segs, effects: saved, revisions: [{ note: "Effect changes", paid: false, kind: "effects", effects: saved }, { note: "cut more", paid: false }] }, picks, segs, []);
  assert.equal(r.effects!.graphics.length, 0, "the removed card doesn't come back");
  assert.deepEqual(r.effects!.sfx.map(s => s.sound), ["chime"], "only the agent's own effects");
});

test("review: note+effects revision re-anchors the edited transitions to the new cut", async () => {
  const { agentEffects } = await import("../../src/modules/reel-studio/reel-picks.js");
  const edited: EditEffects = { ...NO_EFFECTS, transitions: [{ after: 1, type: "slideleft", duration: 0.5, source: "pick" }] };
  const newCut = [{ clip: 0, start: 10, end: 14 }, { clip: 1, start: 2, end: 6 }];
  const r = agentEffects({ timeline: segs, effects: NO_EFFECTS, revisions: [{ note: "cut the intro", paid: false, effects: edited }] }, [], newCut, []);
  assert.deepEqual(r.effects!.transitions.map(t => t.after), [0]);
});

test("review: first render resolves the order's picks", async () => {
  const { agentEffects } = await import("../../src/modules/reel-studio/reel-picks.js");
  const r = agentEffects({ timeline: null, effects: null, revisions: [] }, [card({ at: "start" })], segs, []);
  assert.equal(r.effects!.graphics.length, 1);
  assert.equal(agentEffects({ timeline: null, effects: null, revisions: [] }, [], segs, []).effects, null);
});

test("mergeEffects: the AI's sound within 0.6 s of a picked sound of the same kind is dropped (no double click)", () => {
  const picked = { ...NO_EFFECTS, sfx: [{ clip: 0, at: 19.5, sound: "click", source: "pick" as const }] };
  const ai = { ...NO_EFFECTS, sfx: [{ clip: 0, at: 19.0, sound: "click" }, { clip: 0, at: 5, sound: "click" }] };
  assert.deepEqual(mergeEffects(picked, ai).sfx.map(s => s.at), [19.5, 5]);
});
