// Daily: files someone began to attach in the Kohda chat but that never arrived whole are deleted after a day (their
// upload links last an hour). Finished files stay: a chat or a CMA request may still show them.
import { deletePrefix, listObjects, readReportObject } from "../../integrations/storage/storage.client.js";
import { config } from "../../config/index.js";

const DAY = 864e5;
const META = /^chat-uploads\/[^/]+\/[\w-]+\/meta\.json$/;
type Store = { list: typeof listObjects; read: typeof readReportObject; remove: typeof deletePrefix };

/** Looks at a week of days, so a few missed runs leave nothing behind and old files aren't read again every day. */
export async function cleanupChatUploads(now = Date.now(), store: Store = { list: listObjects, read: readReportObject, remove: deletePrefix }) {
  if (store.list === listObjects && !config.storage.isConfigured) return { skipped: "File storage is not configured" };
  let checked = 0;
  let removed = 0;
  for await (const { key, modified } of store.list("chat-uploads/")) {
    const age = now - modified.getTime();
    if (!META.test(key) || age < DAY || age > 8 * DAY) continue;
    checked++;
    const raw = await store.read(key);
    if (!raw || (JSON.parse(raw.toString("utf8")) as { ready?: boolean }).ready !== false) continue;
    await store.remove(key.slice(0, -"meta.json".length));
    removed++;
  }
  return { checked, removed };
}
