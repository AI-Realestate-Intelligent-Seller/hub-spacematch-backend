// Redis for sign-in: (1) the signed-in user behind a session cookie, for SESSION_TTL seconds, so
// requireAuth doesn't query Postgres on every API call; (2) Better Auth's sign-in rate limits.
// Both fall back safely: no Redis = the session is read from the database as before, and rate
// limits use a per-instance memory counter until Redis is back.
import { createHash } from "node:crypto";
import type { AuthUser } from "../../types/auth.js";
import { redis, redisKey } from "./redis.js";

export const SESSION_TTL = 60;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const userIndex = (userId: string) => redisKey("auth", "user", userId);

/** The cache key for this request's session, or undefined when it has no session cookie.
 *  Built from the session cookies only (hashed: the token itself never reaches Redis). */
export function sessionCacheKey(client: string, cookieHeader: string | undefined): string | undefined {
  const tokens = (cookieHeader ?? "")
    .split(";")
    .map(part => part.trim())
    .filter(part => /^(__Secure-|__Host-)?[\w-]+\.session_(token|data)=/.test(part))
    .sort();
  if (!tokens.length) return undefined;
  return redisKey("auth", "session", sha(`${client}\n${tokens.join(";")}`));
}

export async function getCachedSessionUser(key: string): Promise<AuthUser | undefined> {
  const client = await redis();
  if (!client) return undefined;
  try {
    const raw = await client.get(key);
    return raw ? (JSON.parse(raw) as AuthUser) : undefined;
  } catch {
    return undefined;
  }
}

export async function cacheSessionUser(key: string, user: AuthUser) {
  const client = await redis(0);
  if (!client) return;
  try {
    await client
      .multi()
      .set(key, JSON.stringify(user), "EX", SESSION_TTL)
      .sadd(userIndex(user.id), key)
      .expire(userIndex(user.id), SESSION_TTL * 2)
      .exec();
  } catch {
    // Next request reads the database again.
  }
}

/** Drop one session's cached user (sign-out). */
export async function forgetSession(key: string) {
  const client = await redis(0);
  if (!client) return;
  try {
    await client.del(key);
  } catch {
    // Expires within SESSION_TTL anyway.
  }
}

/** Drop every cached session of a user: after a role/status/profile change, removal, or a password
 *  change, so the next request reads the database and sees the change at once. */
export async function forgetUserSessions(userId: string) {
  const client = await redis(0);
  if (!client) return;
  try {
    const keys = await client.smembers(userIndex(userId));
    await client.del(userIndex(userId), ...keys);
  } catch {
    // Expires within SESSION_TTL anyway.
  }
}

/** The user id cached for a session key (to forget all of that user's sessions). */
export async function cachedUserId(key: string): Promise<string | undefined> {
  return (await getCachedSessionUser(key))?.id;
}

// ---- Better Auth rate limits ------------------------------------------------------------------

const memory = new Map<string, { count: number; until: number }>();

function consumeInMemory(key: string, window: number, max: number) {
  const now = Date.now();
  if (memory.size > 10_000) for (const [k, v] of memory) if (v.until <= now) memory.delete(k);
  const entry = memory.get(key);
  if (!entry || entry.until <= now) {
    memory.set(key, { count: 1, until: now + window * 1000 });
    return { allowed: true, retryAfter: null };
  }
  entry.count++;
  return entry.count <= max
    ? { allowed: true, retryAfter: null }
    : { allowed: false, retryAfter: Math.ceil((entry.until - now) / 1000) };
}

/** Better Auth customStorage: fixed window per key, shared by every instance through Redis. */
export const redisRateLimitStorage = {
  async consume(key: string, rule: { window: number; max: number }) {
    const client = await redis();
    if (!client) return consumeInMemory(key, rule.window, rule.max);
    try {
      const k = redisKey("auth", "ratelimit", sha(key));
      // SET NX starts the window (works on Redis 6 too, unlike EXPIRE NX); INCR counts this request.
      const result = await client.multi().set(k, "0", "EX", rule.window, "NX").incr(k).ttl(k).exec();
      if (!result || result.some(([error]) => error)) throw new Error("rate limit transaction failed");
      const count = Number(result[1]?.[1] ?? 0);
      const ttl = Number(result?.[2]?.[1] ?? rule.window);
      if (count <= rule.max) return { allowed: true, retryAfter: null };
      return { allowed: false, retryAfter: ttl > 0 ? ttl : rule.window };
    } catch {
      return consumeInMemory(key, rule.window, rule.max);
    }
  },
};
