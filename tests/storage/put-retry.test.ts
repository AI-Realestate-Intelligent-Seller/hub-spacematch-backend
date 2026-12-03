import assert from "node:assert/strict";
import { test } from "node:test";
import { withStorageRetry } from "../../src/integrations/storage/storage.client.js";

const garbled = () => Object.assign(new Error("@aws-sdk XML parse error: unexpected content."), { $response: { statusCode: 502, body: "<html>Bad gateway</html>" } });

test("an unreadable storage answer is retried, then succeeds", async () => {
  let calls = 0;
  await withStorageRetry(async () => { if (++calls < 3) throw garbled(); }, 0);
  assert.equal(calls, 3);
});

test("after the retries the error says what storage answered", async () => {
  await assert.rejects(withStorageRetry(async () => { throw garbled(); }, 0), /Storage answered 502/);
});

test("other errors are not retried", async () => {
  let calls = 0;
  await assert.rejects(withStorageRetry(async () => { calls++; throw new Error("Access Denied"); }, 0), /Access Denied/);
  assert.equal(calls, 1);
});
