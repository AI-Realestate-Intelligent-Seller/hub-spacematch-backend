// tsx --test tests/users/languages.test.ts — preferred languages are cleaned before saving (pure).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanLanguages } from "../../src/shared/languages.js";

test("nothing chosen (or nothing known) → English", () => {
  assert.deepEqual(cleanLanguages([]), ["en"]);
  assert.deepEqual(cleanLanguages(null), ["en"]);
  assert.deepEqual(cleanLanguages(["xx"]), ["en"]);
});

test("keeps the order they chose, drops repeats and unknown codes", () => {
  assert.deepEqual(cleanLanguages(["es", "en", "ES", "zz", "ur"]), ["es", "en", "ur"]);
});

test("the mic only transcribes in their preferred languages", async () => {
  const { listenLanguages } = await import("../../src/modules/assistant/assistant.voice.js");
  assert.deepEqual(listenLanguages(undefined, ["en", "es", "zh", "ur"]), ["en", "es", "zh", "ur"]); // detect among theirs
  assert.deepEqual(listenLanguages("ur", ["en", "ur"]), ["ur"]); // picked one of theirs: only that
  assert.deepEqual(listenLanguages("hi", ["en", "ur"]), ["en", "ur"]); // not theirs: back to detecting among theirs
  assert.deepEqual(listenLanguages(undefined, null), ["en"]); // nothing saved → English
});
