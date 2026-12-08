// Access token for a Google service account (JWT bearer grant). Cached per account + scope.
import { createSign } from "node:crypto";

const cache = new Map<string, { token: string; expires: number }>();

export async function serviceAccountAccessToken(email: string, privateKey: string, scope: string): Promise<string> {
  const key = `${email}|${scope}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.token;
  const audience = "https://oauth2.googleapis.com/token";
  const encode = (obj: object) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const message = [encode({ alg: "RS256", typ: "JWT" }), encode({ iss: email, scope, aud: audience, iat: now, exp: now + 3600 })].join(".");
  const signature = createSign("RSA-SHA256").update(message).sign(privateKey.replace(/\\n/g, "\n"), "base64url");
  const res = await fetch(audience, {
    method: "POST", signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${message}.${signature}` }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!res.ok || !body.access_token) throw new Error(`Google sign-in failed (HTTP ${res.status}): ${body.error_description ?? body.error ?? "no token"}`);
  cache.set(key, { token: body.access_token, expires: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 120) * 1000 });
  return body.access_token;
}
