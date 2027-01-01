// Redis response cache for the whole API (/api/v1). Optional: with REDIS_URL empty or Redis down,
// requests go straight to the database (X-Cache: BYPASS) and nothing else changes.
//
// Reads (GET): each path is matched against RULES. A match names a scope (a group of related data)
// and a TTL. Signed-in responses are cached per user (id, role and permissions in the key), so one person never
// sees another's data; the lookup runs inside requireAuth, after the session check. Public rules
// (no sign-in) are cached once for everyone. Every response says X-Cache: HIT, MISS or BYPASS.
//
// Writes (POST/PUT/PATCH/DELETE): a successful write clears its resource's scope and the scopes
// that show the same data (AFFECTS) before the response is sent, so the page's refetch is fresh.
// Background jobs and cron tasks clear everything when they finish (see job.service / cron).
// TTLs are short, so anything the map misses is at most that many seconds old.
//
// Never cached: live progress that pages poll (CMA builder, seller-list builds, mail drops, reel
// orders), sign-in flows (Google, Drive), cron, health, worker endpoints, token links that record
// views, and anything that isn't JSON.
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { cacheGet, cacheSet, invalidateCache } from "../integrations/cache/redis-cache.js";
import { permissionsFor } from "../shared/permissions.js";
import { redisConfigured } from "../integrations/cache/redis.js";

type Policy = { scope: string; ttl: number; audience: "user" | "public" };
type Pending = Policy & { checked?: boolean };

// Every GET is cached unless it is in NEVER. Signed-in routes are cached per user and only served
// after requireAuth, so a route without sign-in can never be served from a user's cache.
const NEVER: RegExp[] = [
  /^\/(health|cron|auth|cma-worker|invites|view-as)(\/|$)/, // status checks, scheduled tasks, sign-in, worker (key auth), invite links, view-as end
  /^\/users\/[^/]+\/view-as$/, // who viewed an account: always current
  /^\/listings\/[^/]+\/hand-deliver(\/|$)/, // owner names, and scans change outside the listing
  /^\/public\/mailers\//, // QR landing: every open records a scan
  /^\/public\/login-domains$/, // admins change it in Settings: always current
  /^\/(drive\/(connect|callback|picker)|google-mail\/callback|dotloop\/(connect|callback))$/, // OAuth hand-offs and tokens
  /^\/slack-connect(\/|$)/, // Slack workspaces: connect, callback, always current
  /^\/github(\/|$)/, // admins' GitHub connections: OAuth hand-off, always current
  /^\/(canva|zenlist|giraffe360)(\/|$)/, // agents' Canva / Zenlist / Giraffe360 connections: OAuth hand-off, always current
  /^\/(calendar|connect-links)(\/|$)/, // Google Calendar (live events, OAuth hand-off) and one-time connect links
  /^\/lob-connection(\/|$)/, // the person's own Lob account: always current
  /^\/card-payments(\/|$)/, // payment state must always be current
  /^\/coding(\/|$)/, // Coding desk: live progress
  /^\/public\/previews\//, // its previews: gone the moment the work is approved
  /^\/assistant(\/|$)/, // Jarvis conversations and usage: always current
  /^\/kohda-connect(\/|$)/, // standalone Kohda: sign-in tokens, OAuth-style hand-off
];

/** No sign-in: one cached copy per URL (token links only read; their opens are separate POSTs). */
const PUBLIC: [RegExp, Policy][] = [
  [/^\/public\/pros$/, { scope: "vendors", ttl: 120, audience: "public" }],
  [/^\/public\/roster(\/|$)/, { scope: "team", ttl: 120, audience: "public" }],
  [/^\/public\/reviews\//, { scope: "market-me", ttl: 30, audience: "public" }],
  [/^\/public\/why\//, { scope: "why", ttl: 30, audience: "public" }],
  [/^\/public\/appointments\//, { scope: "desk", ttl: 15, audience: "public" }],
  [/^\/portal\/[^/]+\/cma(\/|$)/, { scope: "cma", ttl: 15, audience: "public" }],
  [/^\/portal\//, { scope: "listings", ttl: 20, audience: "public" }],
  [/^\/forms\/[^/]+\/context$/, { scope: "forms", ttl: 60, audience: "public" }],
  [/^\/reel-studio\/catalog(\/|$)/, { scope: "reel-studio", ttl: 300, audience: "public" }],
];

/** Pages poll these for progress written by workers: a few seconds only (workers also clear them). */
const LIVE_TTL = 5;
const LIVE: RegExp[] = [
  /^\/listings\/[^/]+\/(cma\/status|plan|social)$/,
  /^\/dotloop\/(me|connections)$/,
  /^\/cma-reports(\/|$)/,
  /^\/seller-lists\/(mine|orders|lob-month|[^/]+\/mail)$/,
  /^\/reel-studio\/(orders|queue|ledger|broll|drive|my-voice|assets)(\/|$)/,
  /^\/mailers\/(?!lob$)[^/]+$/,
  /^\/drive\/(status|videos|me)$/,
  /^\/cma(\/|$)/,
  /^\/(desk|forms\/counts|new-leads\/home-count)(\/|$)/,
  /^\/open-houses\/[^/]+\/signin$/, // the host's live guest list
];

/** Signed-in GETs: seconds per resource (first path segment). Anything not listed: DEFAULT_TTL. */
const DEFAULT_TTL = 30;
const TTL: Record<string, number> = {
  listings: 20, "launch-desk": 20, "open-houses": 30, "ad-orders": 20, forms: 15,
  users: 60, team: 30, settings: 60, vendors: 60, "commission-buildings": 60, "rental-inventory": 30, announcements: 30,
  "help-requests": 20, feedback: 30, "email-templates": 60, "market-me": 30, "past-clients": 30,
  "seller-lists": 30, mailers: 20, "reel-studio": 60, "tool-setup": 60, why: 30,
  learning: 60, "growth-score": 60, today: 60, "daily-clients": 60, "hot-sheet": 60, "new-leads": 30, fub: 30, dotloop: 30, notifications: 15, "google-mail": 30, drive: 30,
};
const STATIC = /^\/reel-studio\/music$/; // built-in list

/** A write to the key resource also changes what these scopes show. "*" = everything. */
const AFFECTS: Record<string, readonly string[]> = {
  users: ["*"], team: ["*"], settings: ["*"], invites: ["*"], // names, photos, roles show everywhere (an invite link can create a user)
  listings: ["mailers", "open-houses", "ad-orders", "cma", "cma-reports", "today", "market-me", "growth-score", "team", "launch-desk"],
  "open-houses": ["listings", "learning", "launch-desk"], // hosting an open house auto-checks a 90-day plan task
  "ad-orders": ["listings", "launch-desk"],
  forms: ["listings", "new-leads", "today", "team", "growth-score", "help-requests", "open-houses"],
  cma: ["listings", "cma-reports", "today"],
  "cma-worker": ["cma", "listings", "today", "new-leads"],
  "cma-reports": ["cma", "listings"],
  portal: ["listings", "market-me"],
  "help-requests": ["today"],
  "market-me": ["listings", "learning", "hot-sheet"], // review requests and areas auto-check 90-day plan tasks
  "past-clients": ["today"],
  desk: ["today"],
  mailers: ["seller-lists"],
  "seller-lists": ["mailers"],
  "lob-connection": ["mailers", "seller-lists"], // whose Lob mails the cards, and who is billed
  "hot-sheet": ["mailers"], // a postcard draft
  drive: ["reel-studio"],
  "tool-setup": ["team", "growth-score"],
  "growth-score": ["learning"], // saved profile links auto-check 90-day plan tasks
  why: ["team"],
  learning: ["growth-score", "team"],
  "new-leads": ["today", "cma", "forms"], // the Inbox lists Lofty leads too
  "google-mail": ["listings"],
  "voice-fill": [],
  dotloop: ["today", "listings"],
  canva: [], zenlist: [], giraffe360: [],
  notifications: [],
  // public routes: /public/<x> writes belong to these resources
  reviews: ["market-me"], appointments: ["desk", "today"], "public-mailers": ["mailers", "seller-lists"],
  "public-pros": ["forms", "today"], // a website pro request is a new inbox lead
};
const PUBLIC_RESOURCE: Record<string, string> = { reviews: "reviews", appointments: "appointments", mailers: "public-mailers", why: "why", roster: "team", pros: "vendors", "pro-contact": "public-pros" };

/** Writes that change nothing a cached page shows (beacons, push sign-ups). */
const NO_INVALIDATE = [
  /^\/team\/activity$/, /^\/announcements\/push-subscriptions$/, /^\/public\/why\/[^/]+\/ping$/, /^\/public\/why\/ping$/,
  /^\/portal\/[^/]+\/seen$/, /^\/assistant(\/|$)/, /^\/coding(\/|$)/, /^\/kohda-connect(\/|$)/,
];

const normalise = (path: string) => path.toLowerCase().replace(/\/+$/, "") || "/";

export function policyFor(req: Pick<Request, "query">, path: string): Policy | undefined {
  if (NEVER.some(r => r.test(path))) return undefined;
  if (req.query.live !== undefined || req.query.fresh !== undefined) return undefined; // "copy the latest now"
  for (const [pattern, policy] of PUBLIC) if (pattern.test(path)) return policy;
  const resource = path.split("/")[1] ?? "";
  if (!resource) return undefined;
  if (STATIC.test(path)) return { scope: resource, ttl: 300, audience: "user" };
  const ttl = LIVE.some(r => r.test(path)) ? LIVE_TTL : (TTL[resource] ?? DEFAULT_TTL);
  return { scope: resource, ttl, audience: "user" };
}

function scopesForWrite(path: string): string[] | undefined {
  if (NO_INVALIDATE.some(r => r.test(path))) return undefined;
  const parts = path.split("/");
  const resource = parts[1] === "public" ? (PUBLIC_RESOURCE[parts[2] ?? ""] ?? "*") : (parts[1] ?? "");
  if (!resource) return undefined;
  const affects = AFFECTS[resource];
  // A resource this map doesn't know about clears everything (safe default for new modules).
  if (!affects && !TTL[resource]) return ["*"];
  const scopes = [resource, ...(affects ?? [])];
  return scopes.includes("*") ? ["*"] : scopes;
}

// The browser's own Cache-Control (DevTools "Disable cache", hard reload) is ignored on purpose: it is
// about the browser cache, and this server cache is already cleared by every write.
function bypassed(req: Request) {
  return req.originalUrl.length > 2048 || Boolean(req.get("Range"));
}

const identity = (req: Request, policy: Policy) => JSON.stringify([
  req.originalUrl,
  req.get("x-spacematch-client") === "admin" ? "admin" : "hub",
  ...(policy.audience === "user" && req.user ? [req.user.id, req.user.role, req.user.email, permissionsFor(req.user.role).join()] : []),
]);

/** Look up the cache for this request. Returns true when the cached response was sent. */
async function serve(req: Request, res: Response, policy: Pending): Promise<boolean> {
  policy.checked = true;
  const { key, hit } = await cacheGet(policy.scope, identity(req, policy));
  if (hit !== undefined) {
    res.status(200).set("X-Cache", "HIT").type("application/json").send(hit);
    return true;
  }
  if (key) res.locals.apiCacheKey = key;
  return false;
}

/** Called by requireAuth once req.user is set: serves a signed-in GET from the cache if it can. */
export async function serveCachedForUser(req: Request, res: Response): Promise<boolean> {
  const policy = res.locals.apiCache as Pending | undefined;
  if (!policy || policy.checked || policy.audience !== "user" || !req.user) return false;
  return serve(req, res, policy);
}

/** Mounted once on /api/v1, before every module router. */
export const apiCache: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  if (!redisConfigured()) return next();
  const path = normalise(req.path);

  if (req.method === "GET") {
    const policy = bypassed(req) ? undefined : policyFor(req, path);
    if (!policy) {
      res.set("X-Cache", "BYPASS");
      return next();
    }
    const pending: Pending = { ...policy };
    res.locals.apiCache = pending;
    if (policy.audience === "user") res.set("Cache-Control", "private, no-store");
    res.set("X-Cache", "BYPASS"); // replaced by MISS once a key exists, HIT on a hit

    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      const key = res.locals.apiCacheKey as string | undefined;
      if (key && res.statusCode >= 200 && res.statusCode < 300) {
        res.set("X-Cache", "MISS");
        const text = JSON.stringify(body);
        if (text !== undefined) void cacheSet(key, text, policy.ttl);
      }
      return json(body);
    };

    if (policy.audience === "public" && (await serve(req, res, pending))) return;
    return next();
  }

  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const scopes = scopesForWrite(path);
  if (!scopes) return next();

  const end = res.end.bind(res);
  let waiting = false;
  res.end = ((...args: Parameters<typeof res.end>) => {
    if (waiting) return res;
    if (res.statusCode < 200 || res.statusCode >= 400) return end(...args);
    // Clear before the response reaches the client, so its refetch never gets the old data.
    waiting = true;
    void invalidateCache(scopes).finally(() => {
      if (!res.destroyed) end(...args);
    });
    return res;
  }) as typeof res.end;
  next();
};
