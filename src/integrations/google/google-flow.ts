// A Google sign-in in progress (Drive or Calendar): GET /<flow>/connect, or a one-time connect link, sends the browser
// to Google; Google sends it back to GET /<flow>/callback. What's needed in between (who, the PKCE verifier, where to
// go back to) lives in a short-lived signed cookie on the callback path, so the callback needs no Hub sign-in: the
// cookie can only have been set by this server, in this browser, for this person.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Response } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { authUrl, type GoogleGrant } from "./drive.client.js";

export type GoogleFlow = "drive" | "calendar";
const TTL = 10 * 60 * 1000;
const COOKIE: Record<GoogleFlow, string> = { drive: "hub_drive_state", calendar: "hub_calendar_state" };
const callbackPath = (flow: GoogleFlow) => `/api/v1/${flow}/callback`;

const pendingSchema = z.object({
  userId: z.string(),
  kind: z.enum(["owner", "agent"]).default("agent"),
  back: z.string(),
  state: z.string(),
  verifier: z.string(),
  expires: z.number(),
  /** Started from a one-time connect link (connect-links module): the connect_links row id. */
  link: z.string().optional(),
});
export type GooglePending = z.infer<typeof pendingSchema>;

const cookieOptions = (flow: GoogleFlow) => ({ httpOnly: true, sameSite: "lax" as const, path: callbackPath(flow), secure: new URL(config.appUrl).protocol === "https:" });
const sign = (flow: GoogleFlow, v: string) => createHmac("sha256", config.auth.secret ?? "").update(`${flow}:v1:`).update(v).digest("base64url");

/** Sets the pending cookie and sends the browser to Google's consent screen. */
export function startGoogle(res: Response, flow: GoogleFlow, p: Omit<GooglePending, "state" | "verifier" | "expires"> & { loginHint?: string }, grant?: GoogleGrant) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const { loginHint, ...rest } = p;
  const payload = Buffer.from(JSON.stringify({ ...rest, state, verifier, expires: Date.now() + TTL })).toString("base64url");
  res.cookie(COOKIE[flow], `${payload}.${sign(flow, payload)}`, { ...cookieOptions(flow), maxAge: TTL });
  res.redirect(authUrl({ state, codeChallenge: createHash("sha256").update(verifier).digest("base64url"), loginHint, grant }));
}

/** The pending sign-in from the callback's cookie (null when missing, tampered with or expired); clears it. */
export function takePending(header: string | undefined, res: Response, flow: GoogleFlow): GooglePending | null {
  const name = COOKIE[flow];
  const raw = header?.split(";").map(s => s.trim()).find(s => s.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
  res.clearCookie(name, cookieOptions(flow));
  const [payload, signature] = raw.split(".");
  if (!payload || !signature) return null;
  const a = Buffer.from(sign(flow, payload));
  const b = Buffer.from(signature);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const v = pendingSchema.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    return v.success && v.data.expires >= Date.now() ? v.data : null;
  } catch {
    return null;
  }
}
