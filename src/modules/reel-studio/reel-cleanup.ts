// Daily: phone uploads (photos / clips / audio) never used in an order are removed after 30 days, and
// uploads that never finished after 1 day (was convex/reelOrders.ts cleanupClipUploads). Hub storage
// isn't the agent's library: their Drive is. Anything an order (other than a cancelled one) points at stays.
import { and, eq, lt, or } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { deleteObject } from "../../integrations/storage/storage.client.js";
import { logger } from "../../utils/logger.js";
import { reelAssets, reelOrders } from "./reel.model.js";

const DAY = 864e5;

export async function cleanupReelUploads(opts: { days?: number } = {}) {
  const db = getOrm();
  const now = Date.now();
  const old = await db.select().from(reelAssets).where(or(
    lt(reelAssets.createdAt, new Date(now - (opts.days ?? 30) * DAY)),
    and(eq(reelAssets.ready, 0), lt(reelAssets.createdAt, new Date(now - DAY))),
  ));
  if (!old.length) return { checked: 0, removed: 0, kept: 0 };
  // Every "hub:<id>" any live order mentions (clips, soundtrack, effect picks, sample, revisions…).
  const owners = [...new Set(old.map(a => a.owner))];
  const used = new Set<string>();
  for (const owner of owners) {
    const orders = await db.select().from(reelOrders).where(eq(reelOrders.owner, owner));
    for (const o of orders) {
      if (o.status === "cancelled") continue;
      for (const m of JSON.stringify([o.clips, o.options, o.revisions, o.timeline, o.effects]).matchAll(/hub:([\w-]+)/g)) used.add(m[1]!);
    }
  }
  let removed = 0;
  let kept = 0;
  for (const a of old) {
    if (a.ready && used.has(a.id)) { kept++; continue; }
    for (let part = 0; part < a.parts; part++) await deleteObject(`reels/assets/${a.id}/${part}`).catch(() => {});
    await db.delete(reelAssets).where(eq(reelAssets.id, a.id));
    removed++;
  }
  logger.info("Reel uploads cleanup", { checked: old.length, removed, kept });
  return { checked: old.length, removed, kept };
}
