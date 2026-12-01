// Encrypts small secrets at rest (e.g. Google refresh tokens) with AES-256-GCM. The key is derived from
// AUTH_SECRET (HKDF, per purpose), so no extra secret to manage; rotating AUTH_SECRET means reconnecting.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { config } from "../config/index.js";

function key(purpose: string): Buffer {
  if (!config.auth.secret) throw new Error("AUTH_SECRET is not set.");
  return Buffer.from(hkdfSync("sha256", config.auth.secret, "hub-secret-box", purpose, 32));
}

/** "v1.<iv>.<tag>.<ciphertext>" (base64url). */
export function seal(plain: string, purpose: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(purpose), iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function open(sealed: string, purpose: string): string {
  const [v, iv, tag, data] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("Unreadable secret.");
  const d = createDecipheriv("aes-256-gcm", key(purpose), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
}
