import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanupChatUploads } from "../../src/modules/assistant/assistant.cleanup.js";

test("only uploads that never finished, and are over a day old, are deleted", async () => {
  const now = Date.parse("2027-01-10T00:00:00Z");
  const files: Record<string, [days: number, ready: boolean]> = { half: [2, false], done: [2, true], today: [0.5, false] };
  const gone: string[] = [];
  const r = await cleanupChatUploads(now, {
    async *list() {
      for (const [id, [days]] of Object.entries(files)) {
        for (const f of ["0", "meta.json"]) yield { key: `chat-uploads/u1/${id}/${f}`, modified: new Date(now - days * 864e5) };
      }
    },
    read: async key => Buffer.from(JSON.stringify({ ready: files[key.split("/")[2]!]![1] })),
    remove: async prefix => gone.push(prefix),
  });
  assert.deepEqual(gone, ["chat-uploads/u1/half/"]);
  assert.deepEqual(r, { checked: 2, removed: 1 });
});
