// Canva Connect API (https://www.canva.dev/docs/connect/). OAuth 2.0 authorization code with PKCE (S256):
// the agent approves the Hub on Canva's page; we get an access token (~4 h) and a single-use refresh token.
// Token calls use HTTP Basic (client id:secret) with a form body.
import { config } from "../../config/index.js";
import type { OAuthAppClient } from "../app-connections/app-connection.oauth.js";
import { basicAuth, bearerGet, formPost, tokenRequest } from "../app-connections/oauth-http.js";

const NAME = "Canva";

export function redirectUri() {
  return config.canva.redirectUri ?? `${config.appUrl}/api/v1/canva/callback`;
}

const auth = () => basicAuth(config.canva.clientId ?? "", config.canva.clientSecret ?? "");

/** Canva's approval page. `state` comes back on the callback (CSRF check). */
export function authorizeUrl(state: string, codeChallenge: string) {
  const url = new URL(config.canva.authUrl);
  url.search = new URLSearchParams({
    code_challenge: codeChallenge,
    code_challenge_method: "s256",
    scope: config.canva.scopes,
    response_type: "code",
    client_id: config.canva.clientId ?? "",
    state,
    redirect_uri: redirectUri(),
  }).toString();
  return url.toString();
}

export const exchangeCode = (code: string, codeVerifier: string) =>
  tokenRequest(NAME, `${config.canva.apiUrl}/v1/oauth/token`, { grant_type: "authorization_code", code, code_verifier: codeVerifier, redirect_uri: redirectUri() }, { Authorization: auth() });

/** A new access token. Canva's refresh tokens work once: the new one replaces it. */
export const refreshTokens = (refreshToken: string) =>
  tokenRequest(NAME, `${config.canva.apiUrl}/v1/oauth/token`, { grant_type: "refresh_token", refresh_token: refreshToken }, { Authorization: auth() });

/** Disconnect: revoking the refresh token ends the whole approval. Best effort. */
export const revoke = (token: string) =>
  formPost(`${config.canva.apiUrl}/v1/oauth/revoke`, { token, client_id: config.canva.clientId ?? "", client_secret: config.canva.clientSecret ?? "" });

/** Who the connection is: display name (profile:read) and Canva user id. */
export async function account(accessToken: string) {
  const [me, profile] = await Promise.all([
    bearerGet<{ team_user?: { user_id?: string; team_id?: string } }>(NAME, `${config.canva.apiUrl}/v1/users/me`, accessToken),
    bearerGet<{ profile?: { display_name?: string } }>(NAME, `${config.canva.apiUrl}/v1/users/me/profile`, accessToken).catch(() => ({ profile: undefined })),
  ]);
  return { accountId: me.team_user?.user_id, accountLabel: profile.profile?.display_name?.trim() || "Canva account" };
}

export const canvaClient: OAuthAppClient = {
  provider: "canva",
  name: NAME,
  isConfigured: () => config.canva.isConfigured,
  authorizeUrl,
  exchangeCode,
  refreshTokens,
  revoke,
  account,
};
