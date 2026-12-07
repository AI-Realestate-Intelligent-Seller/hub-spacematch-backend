// dotloop Public API v2 (https://dotloop.github.io/public-api). OAuth 2.0 authorization code flow:
// the agent approves the Hub on dotloop's page; we get an access token (~12 h) and a refresh token.
// Token calls use HTTP Basic (client id:secret) with every parameter in the query string.
// Rate limit: 100 requests a minute per agent; a 429 is retried once after the reset time.
import { config } from "../../config/index.js";

const AUTH = "https://auth.dotloop.com/oauth";
const API = "https://api-gateway.dotloop.com/public/v2";
const TIMEOUT_MS = 15_000;
// Scopes aren't requested per call: dotloop grants the ones set on the Hub's API client. The Hub only
// reads (GET) for now; writes come in a later phase, like Lofty.

export class DotloopError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "DotloopError";
  }
  /** The agent's approval is gone (revoked, expired refresh token): they must connect again. */
  get isAuth() {
    return this.status === 401 || this.status === 403;
  }
}

export type DotloopTokens = { accessToken: string; refreshToken: string; expiresAt: Date; scope: string };

function basic() {
  const { clientId, clientSecret } = config.dotloop;
  if (!clientId || !clientSecret) throw new DotloopError("dotloop isn't set up on this Hub yet (DOTLOOP_CLIENT_ID / SECRET).");
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

export function redirectUri() {
  return config.dotloop.redirectUri ?? `${config.appUrl}/api/v1/dotloop/callback`;
}

/** dotloop's approval page for this agent. `state` comes back on the callback (CSRF check). */
export function authorizeUrl(state: string) {
  const url = new URL(`${AUTH}/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.dotloop.clientId ?? "",
    redirect_uri: redirectUri(),
    state,
    redirect_on_deny: "true", // "Deny" comes back to the Hub instead of stopping on dotloop
  }).toString();
  return url.toString();
}

async function tokenCall(params: Record<string, string>): Promise<DotloopTokens> {
  const res = await fetch(`${AUTH}/token?${new URLSearchParams(params)}`, {
    method: "POST",
    headers: { Authorization: basic(), Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    // 400/401 here = the code or refresh token is no longer valid: the agent connects again.
    throw new DotloopError(`dotloop sign-in failed (${res.status}).`, res.status === 400 ? 401 : res.status);
  }
  const body = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
  if (!body.access_token || !body.refresh_token) throw new DotloopError("dotloop sent no token.");
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: new Date(Date.now() + (body.expires_in ?? 43_000) * 1000),
    scope: body.scope ?? "",
  };
}

export const exchangeCode = (code: string, state: string) =>
  tokenCall({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), state });

/** A new access token. dotloop allows one valid token per agent, so callers must not refresh in parallel. */
export const refreshTokens = (refreshToken: string) => tokenCall({ grant_type: "refresh_token", refresh_token: refreshToken });

/** Disconnect: dotloop invalidates the access and refresh tokens. Best effort. */
export async function revoke(accessToken: string) {
  await fetch(`${AUTH}/token/revoke?${new URLSearchParams({ token: accessToken })}`, {
    method: "POST",
    headers: { Authorization: basic() },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => undefined);
}

/** GET a v2 endpoint with the agent's access token. Follows merged-loop redirects; retries one 429. */
export async function dotloopGet<T>(accessToken: string, path: string, retried = false): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 429 && !retried) {
    const reset = Number(res.headers.get("X-RateLimit-Reset"));
    // The docs give the reset in ms; wait at most 30 s either way.
    const waitMs = Math.min(30_000, Number.isFinite(reset) && reset > 0 ? (reset > 1_000 ? reset : reset * 1000) : 10_000);
    await new Promise(r => setTimeout(r, waitMs));
    return dotloopGet<T>(accessToken, path, true);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const detail = (() => {
      try {
        return (JSON.parse(text) as { errors?: { detail?: string }[] }).errors?.[0]?.detail;
      } catch {
        return undefined;
      }
    })();
    throw new DotloopError(`dotloop ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
  }
  return (await res.json()) as T;
}

// ---- Response shapes (only the fields the Hub uses) ----

export type DotloopAccount = { id: number; firstName?: string; lastName?: string; email?: string; defaultProfileId?: number };
export type DotloopProfile = { id: number; name?: string; type?: string; default?: boolean };
export type DotloopLoop = {
  id: number;
  name: string;
  status?: string;
  transactionType?: string;
  totalTaskCount?: number;
  completedTaskCount?: number;
  created?: string;
  updated?: string;
  loopUrl?: string;
};
/** Sections → fields, every value a string; dates as "01/31/2017". */
export type DotloopDetail = Record<string, Record<string, string> | undefined>;
export type DotloopTask = { id: number; name: string; due?: string; completed?: boolean };
