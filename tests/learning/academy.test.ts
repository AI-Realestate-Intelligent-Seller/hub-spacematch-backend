// SpaceMatch Academy: Viktor's 2026-12 tracks (First Paycheck, 25 Devonshire), private files and playbook videos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PLAYBOOKS } from "../../../frontend/src/lib/playbooks.ts";
import { TRAINING_FILES, TRAINING_VIDEOS } from "../../src/modules/learning/learning.service.js";
import { TRACK_IDS, TRAINING_MODULE_IDS, TRAINING_TRACKS } from "../../src/modules/learning/training.defs.js";

test("9 tracks, First Paycheck first and the Devonshire case study fifth, numbered in order", () => {
  assert.equal(TRAINING_TRACKS.length, 9);
  assert.deepEqual(TRAINING_TRACKS.map(t => t.n), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(TRAINING_TRACKS[0]?.id, "paycheck");
  assert.equal(TRAINING_TRACKS[4]?.id, "devonshire");
  assert.equal(new Set(TRACK_IDS).size, TRACK_IDS.length);
});

test("the older tracks keep their module ids, so saved progress still counts", () => {
  for (const id of ["pb:speed-to-lead", "pb:objections", "pb:open-house", "pb:buyer-consultation", "pb:offers-illinois"])
    assert.ok(TRAINING_MODULE_IDS.includes(id), id);
});

test("a module in two tracks is counted once", () => {
  assert.equal(new Set(TRAINING_MODULE_IDS).size, TRAINING_MODULE_IDS.length);
  const shared = TRAINING_TRACKS[0]!.modules.filter(m => TRAINING_TRACKS.slice(1).some(t => t.modules.some(x => x.id === m.id)));
  assert.ok(shared.length > 0, "First Paycheck reuses playbooks from other tracks");
});

test("every playbook a track links to exists, and quizzes are well formed", () => {
  const ids = new Set(PLAYBOOKS.map(p => p.id));
  for (const t of TRAINING_TRACKS) {
    for (const m of t.modules) if (m.playbook) assert.ok(ids.has(m.playbook), `${t.id}: ${m.playbook}`);
    assert.equal(t.quiz.length, 5, t.id);
    for (const q of t.quiz) assert.ok(q.answer >= 0 && q.answer < q.options.length, `${t.id}: ${q.q}`);
  }
});

test("the two new private PDFs are in the import list", () => {
  assert.ok(TRAINING_FILES.includes("pay-at-closing-leads"));
  assert.ok(TRAINING_FILES.includes("devonshire-case-study"));
});

test("the backend video list matches the playbooks that have a video", () => {
  const fromPlaybooks = PLAYBOOKS.flatMap(p => (p.video ? [p.video] : [])).sort();
  assert.deepEqual([...TRAINING_VIDEOS].sort(), fromPlaybooks);
});

test("backend and frontend copies of the Academy definitions match", () => {
  const strip = (s: string) => s.replace(/^\/\/ Copy of .*\n/, "");
  const back = readFileSync(new URL("../../src/modules/learning/training.defs.ts", import.meta.url), "utf8");
  const front = readFileSync(new URL("../../../frontend/convex/trainingDefs.ts", import.meta.url), "utf8");
  assert.equal(strip(back), front);
});
