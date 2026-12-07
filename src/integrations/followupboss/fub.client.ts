// Follow Up Boss REST API v1 (https://docs.followupboss.com). Each agent connects their OWN Follow Up Boss
// with their own API key (FUB → Admin → API); the team CRM stays Lofty. Auth is HTTP Basic with the key as
// the username and an empty password. If SpaceMatch registers as a FUB "system", set FUB_SYSTEM and
// FUB_SYSTEM_KEY and every call identifies itself with them (optional, but FUB asks integrations to).
import { config } from "../../config/index.js";

const BASE = "https://api.followupboss.com/v1";

export class FubError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
  /** FUB rejected the key (deleted, regenerated or wrong). */
  get isAuth() {
    return this.status === 401 || this.status === 403;
  }
}

type Json = Record<string, unknown>;
type Options = { method?: "GET" | "POST" | "PUT"; body?: unknown; retried?: boolean };

function headers(apiKey: string): Record<string, string> {
  const h: Record<string, string> = {
    Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (config.fub.system) h["X-System"] = config.fub.system;
  if (config.fub.systemKey) h["X-System-Key"] = config.fub.systemKey;
  return h;
}

/** One call to Follow Up Boss. Waits and retries once when FUB says "too many requests" (429). */
export async function fub<T = Json>(apiKey: string, path: string, opts: Options = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: headers(apiKey),
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 429 && !opts.retried) {
    const wait = Math.min(Number(res.headers.get("retry-after")) || 2, 10);
    await new Promise(r => setTimeout(r, wait * 1000));
    return fub<T>(apiKey, path, { ...opts, retried: true });
  }
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new FubError("Follow Up Boss didn't accept that API key. Copy it again from Follow Up Boss → Admin → API.", res.status);
    }
    throw new FubError(`Follow Up Boss ${res.status}: ${text.slice(0, 200)}`, res.status);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/** GET /identity: who the key belongs to. Used to check a key before saving it. */
export type FubIdentity = {
  account?: { id?: number; name?: string; domain?: string };
  user?: { id?: number; name?: string; firstName?: string; lastName?: string; email?: string };
};
export const identity = (apiKey: string) => fub<FubIdentity>(apiKey, "/identity");

/**
 * POST /events: how FUB wants new leads sent in. FUB finds or creates the person (matching by email/phone,
 * so no duplicates), logs the inquiry on their timeline and starts the agent's action plans for that source.
 */
export type FubEvent = {
  source: string;
  system: string;
  type: "General Inquiry" | "Seller Inquiry" | "Property Search" | "Visited Open House" | "Registration";
  message?: string;
  description?: string;
  person: {
    firstName: string;
    lastName?: string;
    emails?: { value: string }[];
    phones?: { value: string }[];
    tags?: string[];
  };
  property?: { street: string; city?: string; state?: string; code?: string };
};
export const sendEvent = (apiKey: string, event: FubEvent) => fub<Json>(apiKey, "/events", { method: "POST", body: event });
