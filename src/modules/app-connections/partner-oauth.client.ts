// A standard OAuth 2.0 authorization-code client (with PKCE) for partners whose API access is still being arranged
// (Zenlist, Giraffe360). Every URL comes from settings: the client is off until they are set, and the
// profile path / revoke URL are optional (without them the account shows as "<App> account" and disconnect only
// forgets the tokens).
import { config } from "../../config/index.js";
import type { AppConnectionProvider } from "./app-connection.model.js";
import type { OAuthAppClient } from "./app-connection.oauth.js";
import { bearerGet, formPost, tokenRequest } from "./oauth-http.js";

export type PartnerOAuthSettings = {
  clientId?: string;
  clientSecret?: string;
  authUrl?: string;
  tokenUrl?: string;
  revokeUrl?: string;
  apiUrl?: string;
  profilePath?: string;
  scopes: string;
  redirectUri?: string;
  readonly isConfigured: boolean;
};

const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

/** Name and email out of whatever the partner's profile endpoint returns (top level, or under data / user). */
export function accountFromProfile(name: string, body: unknown) {
  const root = (body ?? {}) as Record<string, unknown>;
  const p = ((root.data ?? root.user ?? root.profile ?? root) ?? {}) as Record<string, unknown>;
  const full = text(p.name) || text(p.full_name) || text(p.display_name) || [text(p.first_name), text(p.last_name)].filter(Boolean).join(" ");
  const label = [full, text(p.email)].filter(Boolean).join(" · ");
  return { accountId: text(p.id) || undefined, accountLabel: label || `${name} account` };
}

export function partnerOAuthClient(provider: AppConnectionProvider, name: string, settings: () => PartnerOAuthSettings): OAuthAppClient {
  const s = settings;
  const redirectUri = () => s().redirectUri ?? `${config.appUrl}/api/v1/${provider}/callback`;
  const credentials = () => ({ client_id: s().clientId ?? "", client_secret: s().clientSecret ?? "" });

  return {
    provider,
    name,
    isConfigured: () => s().isConfigured,
    authorizeUrl(state, codeChallenge) {
      const url = new URL(s().authUrl!);
      const params = new URLSearchParams({
        response_type: "code",
        client_id: s().clientId ?? "",
        redirect_uri: redirectUri(),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      });
      if (s().scopes) params.set("scope", s().scopes);
      for (const [k, v] of params) url.searchParams.set(k, v);
      return url.toString();
    },
    exchangeCode: (code, codeVerifier) =>
      tokenRequest(name, s().tokenUrl!, { grant_type: "authorization_code", code, redirect_uri: redirectUri(), code_verifier: codeVerifier, ...credentials() }),
    refreshTokens: refreshToken => tokenRequest(name, s().tokenUrl!, { grant_type: "refresh_token", refresh_token: refreshToken, ...credentials() }),
    async revoke(token) {
      const url = s().revokeUrl;
      if (url) await formPost(url, { token, ...credentials() });
    },
    async account(accessToken) {
      const { apiUrl, profilePath } = s();
      if (!apiUrl || !profilePath) return { accountLabel: `${name} account` };
      const body = await bearerGet<unknown>(name, `${apiUrl}/${profilePath.replace(/^\/+/, "")}`, accessToken);
      return accountFromProfile(name, body);
    },
  };
}
