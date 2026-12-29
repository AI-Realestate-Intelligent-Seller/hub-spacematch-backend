// The token that tells Kohda who is signed in (pure).
import { createHmac, timingSafeEqual } from "node:crypto";
import type { AuthUser } from "../../types/auth.js";

const TOKEN_SECONDS = 600;
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const mac = (key: string, text: string) => createHmac("sha256", key).update(text).digest("base64url");

const FIVE_MINUTES = 5 * 60;
/** Kohda's server calling the Hub (kohda/src/kohda/panel/remote.py sign): at most 5 minutes old, and for this one path. */
export function validKohdaSignature(secret: string, what: string, raw: Buffer, timestamp: string | undefined, signature: string | undefined, now = Date.now()): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp) || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > FIVE_MINUTES) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`kohda-app:${timestamp}:${what}:`).update(raw).digest("hex"));
  const actual = Buffer.from(signature);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Kohda's panel token (kohda/src/kohda/panel/tokens.py): HS256, 10 minutes. */
export function signUser(secret: string, panelId: string, user: AuthUser, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
    sub: user.id, name: user.name, email: user.email.toLowerCase(), role: user.role, aud: panelId, iat, exp: iat + TOKEN_SECONDS,
  })}`;
  return `${body}.${mac(secret, body)}`;
}
