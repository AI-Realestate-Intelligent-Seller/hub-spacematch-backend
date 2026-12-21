// GitHub OAuth App (https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) and the
// few REST calls Settings needs. OAuth App tokens don't expire; they end when the person revokes them, the app is
// deleted, or the grant is revoked (disconnect below).
import { config } from "../../config/index.js";

const WEB = "https://github.com";
const TIMEOUT_MS = 15_000;
/** repo: every repository the account can reach (public and private, including its organizations').
 *  read:org: which organizations it belongs to, so Settings can say where repos come from. */
export const GITHUB_SCOPES = ["repo", "read:org"];

export class GithubError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "GithubError";
  }
  /** The token no longer works: an admin connects again. */
  get isAuth() {
    return this.status === 401;
  }
}

export function redirectUri() {
  return config.github.redirectUri ?? `${config.appUrl}/api/v1/github/callback`;
}

/** GitHub's approval page. `state` comes back on the callback (CSRF check). */
export function authorizeUrl(state: string) {
  const url = new URL(`${WEB}/login/oauth/authorize`);
  url.search = new URLSearchParams({
    client_id: config.github.clientId ?? "",
    redirect_uri: redirectUri(),
    scope: GITHUB_SCOPES.join(" "),
    state,
    allow_signup: "false",
  }).toString();
  return url.toString();
}

export async function exchangeCode(code: string): Promise<{ accessToken: string; scope: string }> {
  const res = await fetch(`${WEB}/login/oauth/access_token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: config.github.clientId, client_secret: config.github.clientSecret, code, redirect_uri: redirectUri() }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // GitHub answers 200 even for a bad code, with { error, error_description }.
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; scope?: string; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) throw new GithubError(`GitHub sign-in failed: ${body.error_description ?? body.error ?? res.status}.`, res.status);
  return { accessToken: body.access_token, scope: body.scope ?? "" };
}

/** One REST call as the connected account. */
export async function githubGet<T>(token: string, path: string): Promise<{ data: T; next: boolean }> {
  const res = await fetch(`${config.github.apiUrl}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "SpaceMatch-Hub",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const message = res.status === 401 ? "GitHub no longer accepts the Hub's access. Connect GitHub again."
      : res.status === 403 ? "GitHub refused this (rate limit or missing permission). Try again in a minute."
      : `GitHub answered ${res.status}.`;
    throw new GithubError(message, res.status);
  }
  return { data: (await res.json()) as T, next: /rel="next"/.test(res.headers.get("link") ?? "") };
}

/** Ends the Hub's access at GitHub (the whole grant, so it disappears from the account's Authorized OAuth Apps). */
export async function revokeGrant(token: string): Promise<void> {
  const { clientId, clientSecret, apiUrl } = config.github;
  await fetch(`${apiUrl}/applications/${encodeURIComponent(clientId ?? "")}/grant`, {
    method: "DELETE",
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "SpaceMatch-Hub",
    },
    body: JSON.stringify({ access_token: token }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}
