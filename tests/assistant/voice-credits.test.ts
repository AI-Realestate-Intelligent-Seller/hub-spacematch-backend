import assert from "node:assert/strict";
import { test } from "node:test";
import { outOfCredits } from "../../src/modules/assistant/assistant.voice.js";

test("admins see why nobody hears the read-aloud voice", () => {
  assert.equal(outOfCredits({ character_count: 10, character_limit: 40_000 }), null);
  assert.equal(outOfCredits({}), null);
  assert.match(outOfCredits({ character_count: 40_000, character_limit: 40_000, next_character_count_reset_unix: 1798899420 })!, /until January 2,/);
  assert.match(outOfCredits({ character_count: 40_100, character_limit: 40_000 })!, /all its credits, so/);
});
