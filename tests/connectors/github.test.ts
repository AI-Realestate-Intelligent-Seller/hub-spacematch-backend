// GitHub connection (Settings › Connectors): the OAuth hand-off parts that need no database or network.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { config } from "../../src/config/index.js";
import { GITHUB_SCOPES, GithubError, authorizeUrl, exchangeCode, redirectUri } from "../../src/modules/github/github.client.js";
import { checkState, handleCallback, signState } from "../../src/modules/github/github.service.js";

const gh = config.github as { clientId?: string; clientSecret?: string; redirectUri?: string };
const auth = config.auth as { secret?: string };
const saved = { ...gh, secret: auth.secret };
const realFetch = globalThis.fetch;
gh.clientId = "Iv1.test-client";
gh.clientSecret = "test-secret";
gh.redirectUri = undefined;
auth.secret ??= "test-auth-secret-at-least-32-characters-long";

afterEach(() => { globalThis.fetch = realFetch; });
process.on("exit", () => { Object.assign(gh, { clientId: saved.clientId, clientSecret: saved.clientSecret, redirectUri: saved.redirectUri }); auth.secret = saved.secret; });

const admin = { id: "admin-1", email: "Admin@Hub.test", role: "admin" } as never;

test("github: the approval page asks for every repository and comes back to the Hub", () => {
  const url = new URL(authorizeUrl("st4te"));
  assert.equal(url.origin + url.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(url.searchParams.get("client_id"), "Iv1.test-client");
  assert.equal(url.searchParams.get("scope"), "repo read:org");
  assert.equal(url.searchParams.get("redirect_uri"), `${config.appUrl}/api/v1/github/callback`);
  assert.equal(url.searchParams.get("state"), "st4te");
  assert.deepEqual(GITHUB_SCOPES, ["repo", "read:org"]);
  gh.redirectUri = "https://api.example.com/api/v1/github/callback";
  assert.equal(redirectUri(), "https://api.example.com/api/v1/github/callback");
  gh.redirectUri = undefined;
});

test("github: the state only works for the same admin, untouched, within 10 minutes", () => {
  const now = Date.now();
  const state = signState("admin-1", now);
  assert.equal(checkState(state, "admin-1", now), true);
  assert.equal(checkState(state, "someone-else", now), false);
  assert.equal(checkState(state, "admin-1", now + 11 * 60_000), false);
  const [payload, mac] = state.split(".");
  const forged = Buffer.from(JSON.stringify({ u: "admin-1", e: now + 9e9, n: "x" })).toString("base64url");
  assert.equal(checkState(`${forged}.${mac}`, "admin-1", now), false);
  assert.equal(checkState(`${payload}.`, "admin-1", now), false);
  assert.equal(checkState(undefined, "admin-1", now), false);
});

test("github: the callback refuses a bad state or a cancelled approval before touching GitHub", async () => {
  globalThis.fetch = (async () => { throw new Error("no network in this test"); }) as typeof fetch;
  const back = (r: string) => `${config.appUrl}/settings?app=github&github=${r}`;
  assert.equal(await handleCallback(admin, { code: "c", state: "nope" }), back("expired"));
  assert.equal(await handleCallback(admin, { error: "access_denied", state: signState("admin-1") }), back("cancelled"));
  assert.equal(await handleCallback(admin, { code: "c", state: signState("admin-1") }), back("failed")); // GitHub unreachable
  gh.clientSecret = undefined;
  assert.equal(await handleCallback(admin, { code: "c", state: signState("admin-1") }), back("not-configured"));
  gh.clientSecret = "test-secret";
});

test("github: a code GitHub rejects is an error, even though GitHub answers 200", async () => {
  let sent: Record<string, string> = {};
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ error: "bad_verification_code", error_description: "The code passed is incorrect or expired." }), { status: 200 });
  }) as typeof fetch;
  await assert.rejects(exchangeCode("old-code"), (e: unknown) => e instanceof GithubError && /incorrect or expired/.test(e.message));
  assert.equal(sent.client_id, "Iv1.test-client");
  assert.equal(sent.code, "old-code");

  globalThis.fetch = (async () => new Response(JSON.stringify({ access_token: "gho_x", scope: "read:org,repo", token_type: "bearer" }), { status: 200 })) as typeof fetch;
  assert.deepEqual(await exchangeCode("good"), { accessToken: "gho_x", scope: "read:org,repo" });
});
