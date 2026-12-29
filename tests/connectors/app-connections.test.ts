// Canva, Zenlist and Giraffe360 connections (Settings › App connections): the parts that need no database or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { config } from "../../src/config/index.js";
import { checkState, pkceFor, signState } from "../../src/modules/app-connections/app-connection.oauth.js";
import { accountFromProfile } from "../../src/modules/app-connections/partner-oauth.client.js";
import { authorizeUrl as canvaAuthorizeUrl, exchangeCode as canvaExchange } from "../../src/modules/canva/canva.client.js";
import * as canva from "../../src/modules/canva/canva.service.js";
import { undoOf } from "../../src/modules/coding/coding.migrations.js";
import * as giraffe360 from "../../src/modules/giraffe360/giraffe360.service.js";
import { zenlistClient } from "../../src/modules/zenlist/zenlist.client.js";
import * as zenlist from "../../src/modules/zenlist/zenlist.service.js";

type Mutable = Record<string, string | undefined>;
const cv = config.canva as unknown as Mutable;
const zl = config.zenlist as unknown as Mutable;
const auth = config.auth as { secret?: string };
const saved = { canva: { ...cv }, zenlist: { ...zl }, secret: auth.secret };
const realFetch = globalThis.fetch;
auth.secret ??= "test-auth-secret-at-least-32-characters-long";

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(cv, { clientId: saved.canva.clientId, clientSecret: saved.canva.clientSecret });
  Object.assign(zl, { clientId: saved.zenlist.clientId, clientSecret: saved.zenlist.clientSecret, authUrl: saved.zenlist.authUrl, tokenUrl: saved.zenlist.tokenUrl });
});
process.on("exit", () => { auth.secret = saved.secret; });

const agent = { id: "agent-1", email: "Agent@Hub.test", role: "agent" } as never;
const unset = () => {
  Object.assign(cv, { clientId: undefined, clientSecret: undefined });
  Object.assign(zl, { clientId: undefined, clientSecret: undefined, authUrl: undefined, tokenUrl: undefined });
  (config.giraffe360 as unknown as Mutable).clientId = undefined;
};

test("app connections: without credentials each app says not set up, and nothing calls out", async () => {
  unset();
  globalThis.fetch = (async () => { throw new Error("no network in this test"); }) as typeof fetch;
  for (const [p, svc] of [["canva", canva], ["zenlist", zenlist], ["giraffe360", giraffe360]] as const) {
    assert.throws(() => svc.connectUrl(agent), (e: { status?: number }) => e.status === 503, p);
    assert.equal(await svc.handleCallback(agent, { code: "c", state: "s" }), `${config.appUrl}/settings?app=${p}&${p}=not-configured`);
  }
});

test("canva: the approval page uses PKCE (S256), the scopes and the Hub's callback", () => {
  Object.assign(cv, { clientId: "canva-id", clientSecret: "canva-secret" });
  const state = signState("canva", "agent-1");
  const { verifier, challenge } = pkceFor("canva", state);
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
  assert.ok(verifier.length >= 43);
  const url = new URL(canvaAuthorizeUrl(state, challenge));
  assert.equal(url.origin + url.pathname, "https://www.canva.com/api/oauth/authorize");
  assert.equal(url.searchParams.get("client_id"), "canva-id");
  assert.equal(url.searchParams.get("code_challenge_method"), "s256");
  assert.equal(url.searchParams.get("code_challenge"), challenge);
  assert.equal(url.searchParams.get("redirect_uri"), `${config.appUrl}/api/v1/canva/callback`);
  assert.match(url.searchParams.get("scope") ?? "", /profile:read/);
  const { url: viaService } = canva.connectUrl(agent);
  assert.ok(viaService.startsWith("https://www.canva.com/api/oauth/authorize?"));
});

test("canva: the code is exchanged with Basic auth and the verifier", async () => {
  Object.assign(cv, { clientId: "canva-id", clientSecret: "canva-secret" });
  let seen: { url: string; auth: string | null; body: URLSearchParams } | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen = { url, auth: new Headers(init.headers).get("Authorization"), body: init.body as URLSearchParams };
    return new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 14400, scope: "profile:read" }), { status: 200 });
  }) as typeof fetch;
  const t = await canvaExchange("the-code", "the-verifier");
  assert.equal(seen?.url, "https://api.canva.com/rest/v1/oauth/token");
  assert.equal(seen?.auth, `Basic ${Buffer.from("canva-id:canva-secret").toString("base64")}`);
  assert.equal(seen?.body.get("code_verifier"), "the-verifier");
  assert.equal(seen?.body.get("grant_type"), "authorization_code");
  assert.equal(t.accessToken, "a");
  assert.equal(t.refreshToken, "r");
  assert.ok(t.expiresAt && t.expiresAt.getTime() > Date.now());
});

test("app connections: the state only works for the same person and the same app", () => {
  const now = Date.now();
  const state = signState("zenlist", "agent-1", now);
  assert.equal(checkState("zenlist", state, "agent-1", now), true);
  assert.equal(checkState("canva", state, "agent-1", now), false);
  assert.equal(checkState("zenlist", state, "agent-2", now), false);
  assert.equal(checkState("zenlist", state, "agent-1", now + 11 * 60_000), false);
});

test("zenlist: the partner approval page comes from settings", () => {
  Object.assign(zl, { clientId: "zl-id", clientSecret: "zl-secret", authUrl: "https://partner.example.com/oauth/authorize?x=1", tokenUrl: "https://partner.example.com/oauth/token" });
  assert.equal(zenlistClient.isConfigured(), true);
  const url = new URL(zenlistClient.authorizeUrl("st", "ch"));
  assert.equal(url.origin + url.pathname, "https://partner.example.com/oauth/authorize");
  assert.equal(url.searchParams.get("x"), "1");
  assert.equal(url.searchParams.get("client_id"), "zl-id");
  assert.equal(url.searchParams.get("redirect_uri"), `${config.appUrl}/api/v1/zenlist/callback`);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
});

test("partner profile: name and email from common shapes, a plain label otherwise", () => {
  assert.deepEqual(accountFromProfile("Zenlist", { data: { id: 7, first_name: "Jane", last_name: "Doe", email: "j@x.com" } }), { accountId: "7", accountLabel: "Jane Doe · j@x.com" });
  assert.deepEqual(accountFromProfile("Giraffe360", { name: "Jane" }), { accountId: undefined, accountLabel: "Jane" });
  assert.deepEqual(accountFromProfile("Giraffe360", null), { accountId: undefined, accountLabel: "Giraffe360 account" });
});

test("app connections: the database change only adds (Approve's own check) and stores no tokens", () => {
  const dir = new URL("../../src/db/migrations/", import.meta.url);
  const file = readdirSync(dir).find(f => f.endsWith("_connected_apps.sql"));
  assert.ok(file);
  const sql = readFileSync(new URL(file, dir), "utf8");
  assert.deepEqual(undoOf({ name: file, when: 0, sql }), ['DROP TABLE IF EXISTS "connected_apps"']);
  assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /\b(REVOKE|GRANT|DROP)\b|token|secret/i);
});
