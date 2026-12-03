import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSceneLog, sceneJoins, sceneTimes, splitAtScenes } from "../../src/modules/reel-studio/reel-scenes.js";
import { effectPicksSchema, resolvePicks } from "../../src/modules/reel-studio/reel-picks.js";
import type { EffectPick } from "../../src/modules/reel-studio/reel.model.js";

test("parseSceneLog reads showinfo pts_time values", () => {
  const log = "[Parsed_showinfo_2 @ 0x1] n:   0 pts:  93000 pts_time:6.2     duration:..\n[Parsed_showinfo_2 @ 0x1] n:   1 pts: 202500 pts_time:13.5 dur";
  assert.deepEqual(parseSceneLog(log), [6.2, 13.5]);
});

test("sceneTimes drops changes near the edges and ones too close together", () => {
  assert.deepEqual(sceneTimes([0.3, 6.2, 6.6, 13.5, 19.6], 20), [6.2, 13.5]);
});

test("splitAtScenes splits a continuous part at its scene changes and maps old indexes to the last piece", () => {
  const r = splitAtScenes([{ clip: 0, start: 0, end: 20 }, { clip: 1, start: 2, end: 5 }], [[6.2, 13.5], [2.5]]);
  assert.deepEqual(r.segments, [
    { clip: 0, start: 0, end: 6.2 }, { clip: 0, start: 6.2, end: 13.5 }, { clip: 0, start: 13.5, end: 20 }, { clip: 1, start: 2, end: 5 },
  ]);
  assert.deepEqual(r.lastPiece, [2, 3]); // clip 1's change at 2.5 would leave a 0.5 s piece: not split
});

test("sceneJoins: clip changes and scene changes count, jump cuts inside one scene don't", () => {
  const segs = [{ clip: 0, start: 0, end: 6.2 }, { clip: 0, start: 6.2, end: 9 }, { clip: 0, start: 9.8, end: 12 }, { clip: 1, start: 0, end: 3 }];
  assert.deepEqual(sceneJoins(segs, [[6.2]]), [1, 3]);
});

const split = [{ clip: 0, start: 0, end: 6.2 }, { clip: 0, start: 6.2, end: 13.5 }, { clip: 0, start: 13.5, end: 20 }];
const scenes = [[6.2, 13.5]];

test("one transition pick 'between' applies at every scene change of a single video", () => {
  const picks: EffectPick[] = [{ kind: "transition", style: "slideup", placement: { at: "between" } }];
  const r = resolvePicks(picks, split, [], scenes);
  assert.deepEqual(r.effects.transitions.map(t => t.after), [0, 1]);
});

test("'between' skips jump cuts inside one scene when real scene changes exist", () => {
  const segs = [{ clip: 0, start: 0, end: 4 }, { clip: 0, start: 4.6, end: 6.2 }, { clip: 0, start: 6.2, end: 12 }];
  const r = resolvePicks([{ kind: "transition", style: "fade", placement: { at: "between" } }], segs, [], [[6.2]]);
  assert.deepEqual(r.effects.transitions.map(t => t.after), [1]);
});

test("AI-decides picks the planner didn't place still get placed", () => {
  const picks: EffectPick[] = [
    { kind: "transition", style: "slideup", placement: { at: "ai" } },
    { kind: "zoom", style: "push", strength: "medium", placement: { at: "ai" } },
    { kind: "sfx", sound: "swipe", placement: { at: "ai" } },
    { kind: "graphic", template: "title-card", animation: "pop", fields: { title: "Coffee Shop" }, placement: { at: "ai" } },
  ];
  const r = resolvePicks(picks, split, [], scenes);
  assert.equal(r.notes.filter(n => n.includes("couldn't be placed")).length, 0, r.notes.join(" | "));
  assert.deepEqual(r.effects.transitions.map(t => t.after), [0, 1]);
  assert.equal(r.effects.zooms.length, 1);
  assert.equal(r.effects.graphics.length, 1);
  assert.ok(r.effects.sfx.some(s => s.sound === "swipe"));
});

test("the zoom fallback doesn't sit on the start card", () => {
  const picks: EffectPick[] = [
    { kind: "graphic", template: "title-card", animation: "pop", fields: { title: "Coffee Shop" }, placement: { at: "start" } },
    { kind: "zoom", style: "push", strength: "medium", placement: { at: "ai" } },
  ];
  const r = resolvePicks(picks, split, [], scenes);
  assert.ok(r.effects.zooms[0]!.start >= 6.2, `zoom at ${r.effects.zooms[0]!.start}`);
});

test("a start graphic is placed at the start", () => {
  const picks: EffectPick[] = [{ kind: "graphic", template: "title-card", animation: "pop", fields: { title: "Coffee Shop", subtitle: "Walkthrough" }, placement: { at: "start" } }];
  const r = resolvePicks(picks, [{ clip: 0, start: 0, end: 20 }], [], [[]]);
  assert.equal(r.effects.graphics.length, 1);
  assert.equal(r.effects.graphics[0]!.start, 0.3);
});

test("a custom placement can carry extra times", () => {
  const picks = effectPicksSchema.parse([{ kind: "zoom", style: "punch", strength: "strong", placement: { at: "custom", clip: 0, t: 2, also: [{ clip: 0, t: 8 }, { clip: 0, t: 15 }] } }]);
  const r = resolvePicks(picks, split, [], scenes);
  assert.deepEqual(r.effects.zooms.map(z => z.start), [2, 8, 15]);
});

test("transition length is the agent's choice, within 0.2-1.2 s", () => {
  const picks = effectPicksSchema.parse([{ kind: "transition", style: "fade", duration: 1, placement: { at: "between" } }]);
  assert.equal(resolvePicks(picks, split, [], scenes).effects.transitions[0]!.duration, 1);
  assert.ok(!effectPicksSchema.safeParse([{ kind: "transition", style: "fade", duration: 3, placement: { at: "between" } }]).success);
});

test("a transition on a reel with no joins says why it was skipped", () => {
  const r = resolvePicks([{ kind: "transition", style: "fade", placement: { at: "between" } }], [{ clip: 0, start: 0, end: 20 }], [], [[]]);
  assert.equal(r.effects.transitions.length, 0);
  assert.ok(r.notes.some(n => /one continuous shot/.test(n)), r.notes.join(" | "));
});

test("a split never cuts through a spoken word: it moves to the nearer edge of the word", () => {
  const words = [[{ text: "coffee", start: 5.9, end: 6.4 }]];
  const r = splitAtScenes([{ clip: 0, start: 0, end: 20 }], [[6.2]], words);
  assert.equal(r.segments[0]!.end, 6.4);
  assert.equal(r.segments[1]!.start, 6.4);
});

test("an AI-decides transition goes at every scene change even when the planner names just one", () => {
  const r = resolvePicks([{ kind: "transition", style: "slideup", placement: { at: "ai" } }], split, [{ pick: 0, clip: 0, at: 6 }], scenes);
  assert.deepEqual(r.effects.transitions.map(t => t.after), [0, 1]);
});

test("an 'end' sound lands just before the last frame, not on it", () => {
  const r = resolvePicks([{ kind: "sfx", sound: "click", placement: { at: "end" } }], split, [], scenes);
  assert.equal(r.effects.sfx[0]!.at, 19.5);
});

const tenParts = Array.from({ length: 10 }, (_, k) => ({ clip: k, start: 0, end: 4 }));

test("a transition mix gives each scene change the next style, in order", () => {
  const picks = effectPicksSchema.parse([{ kind: "transition", style: "fade", mix: ["burn", "spin"], placement: { at: "between" } }]);
  const r = resolvePicks(picks, tenParts);
  assert.deepEqual(r.effects.transitions.map(t => t.type), ["fade", "burn", "spin", "fade", "burn", "spin", "fade", "burn", "spin"]);
});

test("more styles than scene changes: one per change, the rest left out with a note (never stacked)", () => {
  const styles = ["burn", "spin", "heart", "drops", "glitch", "blinds", "bloom", "collage", "exchange", "pageturn", "fire", "zoomout", "wipeleft", "slideup"];
  const picks = effectPicksSchema.parse([{ kind: "transition", style: "fade", mix: styles, placement: { at: "between" } }]);
  const r = resolvePicks(picks, tenParts);
  assert.equal(r.effects.transitions.length, 9);
  assert.equal(new Set(r.effects.transitions.map(t => t.after)).size, 9);
  assert.deepEqual(r.effects.transitions.map(t => t.type), ["fade", ...styles.slice(0, 8)]);
  assert.ok(r.notes.some(n => /6 of your 15 transition styles/.test(n)), r.notes.join(" | "));
});

test("a shuffled mix uses every style once before repeating, and the same order every render", () => {
  const picks = effectPicksSchema.parse([{ kind: "transition", style: "fade", mix: ["burn", "spin"], mixOrder: "shuffle", placement: { at: "between" } }]);
  const a = resolvePicks(picks, tenParts).effects.transitions.map(t => t.type);
  assert.deepEqual(a, resolvePicks(picks, tenParts).effects.transitions.map(t => t.type));
  assert.deepEqual([...a.slice(0, 3)].sort(), ["burn", "fade", "spin"]);
});

test("set times with a mix: each time takes the next style", () => {
  const picks = effectPicksSchema.parse([{ kind: "transition", style: "burn", mix: ["heart"], placement: { at: "custom", clip: 2, t: 0.2, also: [{ clip: 5, t: 0.2 }] } }]);
  assert.deepEqual(resolvePicks(picks, tenParts).effects.transitions.map(t => [t.after, t.type]), [[1, "burn"], [4, "heart"]]);
});

test("graphics placed by scene number: name card in scene 1, kinetic text in scene 2, social post in scene 3", () => {
  const picks = effectPicksSchema.parse([
    { kind: "graphic", template: "name-card", animation: "in-left", fields: { name: "Michael" }, placement: { at: "scene", n: 1 } },
    { kind: "graphic", template: "kinetic-text", animation: "pop", fields: { text: "So much greenery" }, placement: { at: "scene", n: 2 } },
    { kind: "graphic", template: "social-post", animation: "pop", fields: { name: "Michael", text: "Just listed!" }, placement: { at: "scene", n: 3 } },
  ]);
  const r = resolvePicks(picks, split, [], scenes);
  assert.deepEqual(r.effects.graphics.map(g => [g.template, g.start]), [["name-card", 0.3], ["kinetic-text", 6.5], ["social-post", 13.8]]);
  assert.equal(r.notes.length, 0, r.notes.join(" | "));
});

test("a scene number past the last scene uses the last scene, with a note; a transition 'into scene n' sits on that join", () => {
  const picks = effectPicksSchema.parse([
    { kind: "zoom", style: "push", strength: "medium", placement: { at: "scene", n: 9 } },
    { kind: "transition", style: "burn", placement: { at: "scene", n: 3 } },
  ]);
  const r = resolvePicks(picks, split, [], scenes);
  assert.equal(r.effects.zooms[0]!.start, 13.8);
  assert.ok(r.notes.some(n => /only has 3 scenes/.test(n)), r.notes.join(" | "));
  assert.deepEqual(r.effects.transitions.map(t => t.after), [1]);
  assert.ok(!effectPicksSchema.safeParse([{ kind: "zoom", style: "push", strength: "medium", placement: { at: "scene", n: 0 } }]).success);
});
