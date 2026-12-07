// One shared Redis connection for the whole backend (API response cache, signed-in user cache,
// sign-in rate limits). Optional: with REDIS_URL empty, or Redis down, every caller falls back to
// the database, so Redis can only make the API faster, never take it down.
import { Redis } from "ioredis";
import { config } from "../../config/index.js";
import { logger } from "../../utils/logger.js";

let connection: Redis | undefined;
let warned = false;

/** Every key the backend writes starts with this (REDIS_CACHE_NAMESPACE, default spacematch:<env>). */
export const redisKey = (...parts: string[]) => [config.cache.namespace, ...parts].join(":");

function connect() {
  if (!config.cache.url) return undefined;
  if (!connection) {
    connection = new Redis(config.cache.url, {
      connectTimeout: 750,
      commandTimeout: 250,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: attempt => Math.min(attempt * 500, 10_000),
    });
    connection.on("ready", () => {
      warned = false;
      logger.info("Redis connected");
    });
    connection.on("end", () => {
      if (connection?.status === "end") connection = undefined;
    });
    connection.on("error", () => {
      // Never log the error itself: it can contain the connection URL and password.
      if (!warned) logger.warn("Redis unavailable; using the database without a cache");
      warned = true;
    });
  }
  return connection;
}

/** The connection when it is ready, else undefined (the caller skips Redis). On a cold start it
 *  waits briefly for the first connect, so serverless functions get the cache on their first request. */
export async function redis(waitMs = 300): Promise<Redis | undefined> {
  const client = connect();
  if (!client) return undefined;
  if (client.status === "ready") return client;
  if (client.status !== "connecting" && client.status !== "wait") return undefined;
  await new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer);
      client.off("ready", done);
      resolve();
    };
    const timer = setTimeout(done, waitMs);
    client.once("ready", done);
  });
  return (client.status as string) === "ready" ? client : undefined; // changed while we waited
}

export const redisConfigured = () => Boolean(config.cache.url);

/** For GET /health: "not_configured", "ok" with a round-trip time, or "error". */
export async function pingRedis(): Promise<number> {
  const client = await redis(750);
  if (!client) throw new Error("Redis is not connected");
  const started = Date.now();
  await client.ping();
  return Date.now() - started;
}

export function closeRedis() {
  connection?.disconnect();
  connection = undefined;
}
