// Small HTTP helpers for the App connections OAuth clients: form-encoded token calls and JSON GETs.
import { OAuthAppError, type OAuthTokens } from "./app-connection.oauth.js";

const TIMEOUT_MS = 15_000;

/** POST a token endpoint (form body). Any refusal is an OAuthAppError with the status. */
export async function tokenRequest(name: string, url: string, params: Record<string, string>, headers: Record<string, string> = {}): Promise<OAuthTokens> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...headers },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new OAuthAppError(`${name} sign-in failed (${res.status}).`, res.status);
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
  if (!body.access_token) throw new OAuthAppError(`${name} sent no token.`);
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: typeof body.expires_in === "number" ? new Date(Date.now() + body.expires_in * 1000) : undefined,
    scope: body.scope,
  };
}

/** POST a form without caring about the answer (revoking a token on disconnect). */
export async function formPost(url: string, params: Record<string, string>, headers: Record<string, string> = {}) {
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => undefined);
}

/** GET JSON with the person's access token. */
export async function bearerGet<T>(name: string, url: string, accessToken: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new OAuthAppError(`${name} ${res.status}`, res.status);
  return (await res.json()) as T;
}

export const basicAuth = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
