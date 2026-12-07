// Read-through cache for API responses, on the shared Redis connection (./redis.ts).
//
// Invalidation by generation: each scope (a group of related endpoints) has a generation id, and a
// cached entry's key contains it. A write to the scope swaps the id, so every older entry for it is
// unreachable at once (and expires on its TTL). One extra "all" generation is in every key, so a
// background job that may have changed anything clears the whole API cache with one write.
import { createHash, randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { redis, redisKey } from "./redis.js";

export type CacheScope = string;
const ALL = "*";
const maxEntryBytes = 512 * 1024;

const generationKey = (scope: string) => redisKey("api", "generation", scope);

async function generations(client: Redis, scope: CacheScope): Promise<[string, string]> {
  const keys = [generationKey(ALL), generationKey(scope)];
  const found = await client.mget(...keys);
  const ids: string[] = [];
  for (const [i, value] of found.entries()) {
    if (value) {
      ids.push(value);
      continue;
    }
    const id = randomUUID();
    // NX: another instance may have created it a moment ago; use whichever won.
    ids.push((await client.set(keys[i]!, id, "NX")) === "OK" ? id : ((await client.get(keys[i]!)) ?? id));
  }
  return [ids[0]!, ids[1]!];
}

export type CacheResult<T> = { data: T; status: "HIT" | "MISS" | "BYPASS" };

/** The cached value for (scope, identity), or undefined. Throws only on a Redis error. */
async function lookup(client: Redis, scope: CacheScope, identity: string) {
  const [all, own] = await generations(client, scope);
  const hash = createHash("sha256").update(identity).digest("hex");
  const key = redisKey("api", "v2", scope, all, own, hash);
  const cached = await client.get(key);
  return { key, cached };
}

export async function cacheGet(scope: CacheScope, identity: string): Promise<{ key?: string; hit?: string }> {
  const client = await redis();
  if (!client) return {};
  try {
    const { key, cached } = await lookup(client, scope, identity);
    return { key, hit: cached ?? undefined };
  } catch {
    return {};
  }
}

/** Stores a JSON string under a key from cacheGet. A write that happened while the response was
 *  built swapped the generation, so this entry is already unreachable: no stale data is served. */
export async function cacheSet(key: string, json: string, ttlSeconds: number) {
  if (Buffer.byteLength(json) > maxEntryBytes) return;
  const client = await redis(0);
  if (!client) return;
  try {
    await client.set(key, json, "EX", ttlSeconds);
  } catch {
    // Not cached this time; the next request loads it again.
  }
}

export async function readThroughCache<T>(
  scope: CacheScope, identity: string, ttlSeconds: number, load: () => Promise<T>,
): Promise<CacheResult<T>> {
  const { key, hit } = await cacheGet(scope, identity);
  if (hit !== undefined) return { data: JSON.parse(hit) as T, status: "HIT" };
  const data = await load();
  if (!key) return { data, status: "BYPASS" };
  const json = JSON.stringify(data);
  if (json) await cacheSet(key, json, ttlSeconds);
  return { data, status: "MISS" };
}

/** After a write: every cached response in these scopes is dropped. */
export async function invalidateCache(scopes: readonly CacheScope[]) {
  if (!scopes.length) return;
  const client = await redis(0);
  if (!client) return;
  try {
    await client.mset(Object.fromEntries([...new Set(scopes)].map(scope => [generationKey(scope), randomUUID()])));
  } catch {
    // The database write is done either way; old entries expire on their (short) TTL.
  }
}

/** After a background job or cron task: drops every cached API response. */
export const invalidateAllCache = () => invalidateCache([ALL]);
