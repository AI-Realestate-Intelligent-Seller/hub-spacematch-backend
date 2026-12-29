// The connect / status / disconnect flow shared by the OAuth apps in Settings › App connections (Canva, Zenlist,
// Giraffe360). Each app's own service passes its client (approval page, tokens, who the account is); this keeps
// the signed state, PKCE, sealed tokens and the stored connection the same for all of them.
//
// Storage: connected_apps holds what Settings shows; the sealed tokens go in Better Auth's accounts table
// (providerId "oauth-app:<app>", one row per person and app), which Kohda's database tool can't open (0047).
// Nothing else reads those rows: the Hub's sign-in only uses providerId "credential".
//
// PKCE: the code verifier is derived from the signed state with AUTH_SECRET, so nothing is stored between the
// approval page and the callback, and the verifier itself never leaves the server.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { open, seal } from "../../utils/secret-box.js";
import { accounts } from "../auth/auth.model.js";
import { type AppConnection, type AppConnectionProvider, appConnections } from "./app-connection.model.js";

const STATE_TTL_MS = 10 * 60_000;

export type OAuthTokens = { accessToken: string; refreshToken?: string; expiresAt?: Date; scope?: string };
export type OAuthAccount = { accountId?: string; accountLabel: string };

export class OAuthAppError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "OAuthAppError";
  }
  /** The person's approval is gone (revoked, expired refresh token): they must connect again. */
  get isAuth() {
    return this.status === 400 || this.status === 401 || this.status === 403;
  }
}

export type OAuthAppClient = {
  provider: AppConnectionProvider;
  name: string; // "Canva", as people see it
  isConfigured: () => boolean;
  authorizeUrl: (state: string, codeChallenge: string) => string;
  exchangeCode: (code: string, codeVerifier: string) => Promise<OAuthTokens>;
  refreshTokens?: (refreshToken: string) => Promise<OAuthTokens>;
  revoke?: (token: string) => Promise<void>;
  account: (accessToken: string) => Promise<OAuthAccount>;
};

const db = () => getOrm();
const base64url = (b: Buffer) => b.toString("base64url");

export function signState(provider: string, userId: string, now = Date.now()) {
  const payload = base64url(Buffer.from(JSON.stringify({ u: userId, e: now + STATE_TTL_MS, n: base64url(randomBytes(12)) })));
  return `${payload}.${mac(provider, payload)}`;
}

function mac(provider: string, payload: string) {
  return createHmac("sha256", config.auth.secret!).update(`${provider}:v1:${payload}`).digest("base64url");
}

export function checkState(provider: string, state: unknown, userId: string, now = Date.now()) {
  if (typeof state !== "string") return false;
  const [payload, given] = state.split(".");
  if (!payload || !given) return false;
  const expected = Buffer.from(mac(provider, payload));
  const actual = Buffer.from(given);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: string; e?: number };
    return v.u === userId && typeof v.e === "number" && v.e > now;
  } catch {
    return false;
  }
}

/** PKCE verifier (43 chars) for this state, and its S256 challenge. */
export function pkceFor(provider: string, state: string) {
  const verifier = createHmac("sha256", config.auth.secret!).update(`${provider}:pkce:${state}`).digest("base64url");
  return { verifier, challenge: base64url(createHash("sha256").update(verifier).digest()) };
}

/** The three routes' work (and a fresh access token for later features) for one app. */
export function oauthConnection(client: OAuthAppClient) {
  const { provider, name } = client;
  const access = `${provider}-access-token`;
  const refresh = `${provider}-refresh-token`;
  const providerId = `oauth-app:${provider}`;
  const tokenRowId = (userId: string) => `${providerId}:${userId}`;
  const ready = () => client.isConfigured() && Boolean(config.auth.secret);

  async function connectionOf(userId: string): Promise<AppConnection | null> {
    const [row] = await db().select().from(appConnections)
      .where(and(eq(appConnections.provider, provider), eq(appConnections.userId, userId))).limit(1);
    return row ?? null;
  }

  async function tokensOf(userId: string) {
    const [row] = await db().select().from(accounts)
      .where(and(eq(accounts.id, tokenRowId(userId)), eq(accounts.providerId, providerId), eq(accounts.userId, userId))).limit(1);
    return row ?? null;
  }

  /** What Settings shows. Never the tokens. */
  const view = (c: AppConnection) => ({
    accountLabel: c.accountLabel,
    connectedAt: c.connectedAt,
    needsReconnect: c.needsReconnect,
    lastError: c.lastError,
    lastErrorAt: c.lastErrorAt,
  });

  const sealTokens = (t: OAuthTokens) => ({
    accessToken: seal(t.accessToken, access),
    refreshToken: t.refreshToken ? seal(t.refreshToken, refresh) : null,
    accessTokenExpiresAt: t.expiresAt ?? null,
    scope: t.scope ?? "",
  });

  async function status(actor: AuthUser) {
    const c = await connectionOf(actor.id);
    return { configured: ready(), connection: c ? view(c) : null };
  }

  /** The app's approval page for this person (the browser goes there). */
  function connectUrl(actor: AuthUser) {
    if (!ready()) throw serviceUnavailable(`${name} isn't set up on this Hub yet. Ask the developers.`);
    if (actor.role === "guest") throw badRequest(`Guests can't connect ${name}.`);
    const state = signState(provider, actor.id);
    return { url: client.authorizeUrl(state, pkceFor(provider, state).challenge) };
  }

  /** The app sends the person back here. Returns where to send the browser next (Settings, with a result). */
  async function handleCallback(actor: AuthUser, query: Record<string, unknown>): Promise<string> {
    const back = (result: string) => `${config.appUrl}/settings?app=${provider}&${provider}=${result}`;
    if (!ready()) return back("not-configured");
    if (!checkState(provider, query.state, actor.id)) return back("expired");
    if (query.error || typeof query.code !== "string") return back("cancelled");
    try {
      const tokens = await client.exchangeCode(query.code, pkceFor(provider, String(query.state)).verifier);
      const account = await client.account(tokens.accessToken);
      const values = {
        email: actor.email.toLowerCase(),
        accountId: account.accountId ?? null,
        accountLabel: account.accountLabel.slice(0, 160) || name,
        needsReconnect: false,
        lastError: null,
        lastErrorAt: null,
        connectedAt: new Date(),
      };
      const secret = { accountId: account.accountId || actor.id, ...sealTokens(tokens) };
      await db().transaction(async tx => {
        await tx.insert(appConnections).values({ id: newId(), provider, userId: actor.id, ...values })
          .onConflictDoUpdate({ target: [appConnections.provider, appConnections.userId], set: values });
        await tx.insert(accounts).values({ id: tokenRowId(actor.id), providerId, userId: actor.id, ...secret })
          .onConflictDoUpdate({ target: accounts.id, set: secret });
      });
      logger.info(`${provider}: connected`, { user: actor.email });
      return back("connected");
    } catch (e) {
      logger.warn(`${provider}: connect failed`, { user: actor.email, error: String(e).slice(0, 300) });
      return back("failed");
    }
  }

  /** Ends the Hub's access at the app (best effort) and forgets the tokens. */
  async function disconnect(actor: AuthUser) {
    const [c, tokens] = await Promise.all([connectionOf(actor.id), tokensOf(actor.id)]);
    if (tokens?.accessToken && client.revoke && client.isConfigured()) {
      try {
        await client.revoke(tokens.refreshToken ? open(tokens.refreshToken, refresh) : open(tokens.accessToken, access));
      } catch (e) {
        logger.warn(`${provider}: revoke failed`, { user: actor.email, error: String(e).slice(0, 200) });
      }
    }
    await db().transaction(async tx => {
      if (tokens) await tx.delete(accounts).where(eq(accounts.id, tokens.id));
      if (c) await tx.delete(appConnections).where(eq(appConnections.id, c.id));
    });
    return { configured: ready(), connection: null };
  }

  async function markReconnect(c: AppConnection) {
    await db().update(appConnections)
      .set({ needsReconnect: true, lastError: `${name} ended the Hub's access. Connect again.`, lastErrorAt: new Date() })
      .where(eq(appConnections.id, c.id));
  }

  /** A valid access token for this person (refreshed 5 minutes before it expires), or null if not connected. */
  async function accessTokenFor(userId: string): Promise<string | null> {
    const [c, tokens] = await Promise.all([connectionOf(userId), tokensOf(userId)]);
    if (!c || c.needsReconnect || !tokens?.accessToken) return null;
    const expiresAt = tokens.accessTokenExpiresAt;
    if (!expiresAt || expiresAt.getTime() - Date.now() > 5 * 60_000 || !tokens.refreshToken || !client.refreshTokens) {
      return open(tokens.accessToken, access);
    }
    try {
      const fresh = await client.refreshTokens(open(tokens.refreshToken, refresh));
      const sealed = sealTokens(fresh);
      await db().update(accounts)
        .set({ ...sealed, refreshToken: sealed.refreshToken ?? tokens.refreshToken })
        .where(eq(accounts.id, tokens.id));
      return fresh.accessToken;
    } catch (e) {
      if (e instanceof OAuthAppError && e.isAuth) {
        await markReconnect(c);
        return null;
      }
      throw e;
    }
  }

  return { status, connectUrl, handleCallback, disconnect, accessTokenFor };
}
