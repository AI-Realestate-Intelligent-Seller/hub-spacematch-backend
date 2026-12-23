import assert from "node:assert/strict";
import { test } from "node:test";
import { saveProviderKey } from "../../src/modules/api-keys/vercel.service.js";

const key = "mock-credential-123";
const writer = { token: "mock-writer", team: "team_test", project: "prj_test" };
const input = { provider: "gemini", key };

test("rejects unknown variables, extra fields and disabled integration before sending", async () => {
  let calls = 0;
  const send = async () => { calls++; return new Response(); };
  assert.equal((await saveProviderKey(input, null, send)).status, 503);
  for (const data of [{ ...input, provider: "DATABASE_URL" }, { ...input, target: "preview" }, { ...input, key: "" }]) {
    assert.equal((await saveProviderKey(data, writer, send)).status, 400);
  }
  assert.equal(calls, 0);
});

test("provider refusal prevents writes and never echoes credentials", async () => {
  let calls = 0;
  const result = await saveProviderKey(input, writer, async () => {
    calls++;
    return new Response(key, { status: 403 });
  });
  assert.equal(result.status, 422);
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(result).includes(key));
});

test("only verified keys go to production as sensitive variables", async () => {
  for (const failed of [[], [{ error: key }]]) {
    const requests: Array<[string, RequestInit | undefined]> = [];
    const result = await saveProviderKey(input, writer, async (url, options) => {
      requests.push([String(url), options]);
      return requests.length === 1 ? new Response() : Response.json({
        created: { key: "GEMINI_API_KEY", type: "sensitive", value: key }, failed,
      });
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[0]![0], "https://generativelanguage.googleapis.com/v1beta/models");
    assert.equal(requests[1]![0], "https://api.vercel.com/v10/projects/prj_test/env?teamId=team_test&upsert=true");
    assert.deepEqual(JSON.parse(String(requests[1]![1]?.body)), {
      key: "GEMINI_API_KEY", value: key, type: "sensitive", target: ["production"],
    });
    assert.equal(result.status, failed.length ? 502 : 200);
    assert.ok(!JSON.stringify(result).includes(key));
  }
});
