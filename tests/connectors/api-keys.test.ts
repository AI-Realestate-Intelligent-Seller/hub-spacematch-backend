// API keys page: the pure parts of the provider readers (no network: fetch is passed in).
import assert from "node:assert/strict";
import { test } from "node:test";
import { last4, monthStart, readElevenLabs, readOpenAiCost, PROVIDERS } from "../../src/modules/api-keys/providers.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("api keys: only whether a key is set and its last 4 characters", () => {
  assert.deepEqual(last4("sk-abcdef1234"), { set: true, last4: "1234" });
  assert.deepEqual(last4("   "), { set: false, last4: null });
  assert.deepEqual(last4(undefined), { set: false, last4: null });
});

test("api keys: this month starts on the 1st, UTC", () => {
  assert.equal(monthStart(new Date("2026-12-16T10:00:00Z")).toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(monthStart(new Date("2026-01-01T00:00:00Z")).toISOString(), "2026-01-01T00:00:00.000Z");
});

test("api keys: ElevenLabs characters used and the 80% warning", async () => {
  const seen: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    seen.push(`${url} ${new Headers(init?.headers).get("xi-api-key")}`);
    return json(200, { tier: "creator", character_count: 800, character_limit: 1000, next_character_count_reset_unix: 1798761600, status: "active" });
  }) as typeof fetch;
  const r = await readElevenLabs("el-key", fetchFn);
  assert.equal(seen[0], "https://api.elevenlabs.io/v1/user/subscription el-key");
  assert.deepEqual({ plan: r.plan, used: r.used, limit: r.limit, percent: r.percent, warn: r.warn }, { plan: "creator", used: 800, limit: 1000, percent: 80, warn: true });
  assert.equal(r.resetsAt, new Date(1798761600 * 1000).toISOString());

  const empty = await readElevenLabs("el-key", (async () => json(200, { tier: "free", character_count: 0, character_limit: 0 })) as typeof fetch);
  assert.equal(empty.percent, null);
  assert.equal(empty.warn, false);
});

test("api keys: OpenAI spend adds every result across pages", async () => {
  const urls: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    urls.push(url);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer admin-key");
    return url.includes("page=p2")
      ? json(200, { data: [{ results: [{ amount: { value: 1.5, currency: "usd" } }] }], has_more: false, next_page: null })
      : json(200, { data: [{ results: [{ amount: { value: 0.06, currency: "usd" } }] }, { results: [] }], has_more: true, next_page: "p2" });
  }) as typeof fetch;
  const r = await readOpenAiCost("admin-key", new Date("2026-12-01T00:00:00Z"), fetchFn);
  assert.equal(r.costUsd, 1.56);
  assert.match(urls[0], /^https:\/\/api\.openai\.com\/v1\/organization\/costs\?start_time=1796083200&/);
  assert.equal(urls.length, 2);
});

test("api keys: a refused OpenAI admin key says so", async () => {
  await assert.rejects(readOpenAiCost("bad", new Date(), (async () => json(401, { error: { message: "nope" } })) as typeof fetch), /admin key/);
});

test("api keys: five services, each with a billing link and dated prices", () => {
  assert.deepEqual(PROVIDERS.map(p => p.id), ["anthropic", "openai", "gemini", "voyage", "elevenlabs"]);
  for (const p of PROVIDERS) {
    assert.match(p.billingUrl, /^https:\/\//);
    assert.equal(p.checkedOn, "2026-12-16");
    assert.ok(p.plans.length > 0, p.id);
  }
});
