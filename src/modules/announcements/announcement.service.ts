// Announcements rules (was convex/announcements.ts). Admins and ops post and pin; the author or an
// admin can delete. Other modules post through postAnnouncement() (e.g. automatic team news later).
import { config } from "../../config/index.js";
import type { PushMessage } from "../../integrations/push/push.client.js";
import type { AuthUser } from "../../types/auth.js";
import { forbidden, notFound } from "../../utils/http-error.js";
import { type Category, notify, notifyEveryone, recordEnabled } from "../notifications/notification.service.js";
import * as repo from "./announcement.repository.js";
import type { PostInput } from "./announcement.validation.js";
import { can } from "../../shared/permissions.js";

const canPost = (u: AuthUser) => can(u, "announcements.post");

export async function listAnnouncements(actor: AuthUser) {
  const rows = await repo.listRecent();
  rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.getTime() - a.createdAt.getTime());
  // vapidKey: the Web Push public key (null until VAPID keys are set; the page then says
  // notifications aren't set up yet).
  return { canPost: canPost(actor), vapidKey: config.push.publicKey ?? null, rows };
}

/** Posts an announcement. Also used by other modules (pass the author they post as). */
export async function postAnnouncement(author: { email: string; name: string }, a: PostInput) {
  const row = await repo.insertAnnouncement({
    title: a.title ?? null,
    body: a.body,
    link: a.link ?? null,
    pinned: a.pinned,
    authorEmail: author.email.toLowerCase(),
    authorName: author.name,
  });
  // Sent now (not queued): the local job runner only ticks every 10 minutes. notifyEveryone never throws.
  if (a.notify) await notifyEveryone("announcements", { title: row.title || `SpaceMatch · ${row.authorName}`, body: row.body, url: "/announcements" });
  return row;
}

export async function post(actor: AuthUser, a: PostInput) {
  if (!canPost(actor)) throw forbidden("Only team leaders and ops can post announcements.");
  return postAnnouncement({ email: actor.email, name: actor.name || actor.email }, a);
}

export async function setPinned(actor: AuthUser, id: string, pinned: boolean) {
  if (!canPost(actor)) throw forbidden("Only team leaders and ops can pin announcements.");
  const row = await repo.setPinned(id, pinned);
  if (!row) throw notFound("Announcement not found.");
  return row;
}

export async function remove(actor: AuthUser, id: string) {
  const row = await repo.findAnnouncement(id);
  if (!row) return { ok: true };
  if (actor.role !== "admin" && row.authorEmail !== actor.email.toLowerCase()) throw forbidden("Only the author or an admin can delete this.");
  await repo.deleteAnnouncement(id);
  return { ok: true };
}

export async function subscribe(actor: AuthUser, s: { endpoint: string; p256dh: string; auth: string }) {
  await repo.upsertSubscription({ ...s, userEmail: actor.email.toLowerCase() });
  await recordEnabled(actor.email);
  return { ok: true };
}

export async function unsubscribe(endpoint: string) {
  await repo.deleteSubscription(endpoint);
  return { ok: true };
}

// ---------- Web Push (jobs "push.announce" and "push.toEmail") ----------

/** A new announcement to every device that turned notifications on (unless they muted announcements). */
export async function pushAnnouncement(announcementId: string) {
  const row = await repo.findAnnouncement(announcementId);
  if (!row) return { sent: 0, devices: 0 };
  return notifyEveryone("announcements", { title: row.title || `SpaceMatch · ${row.authorName}`, body: row.body, url: "/announcements" });
}

/** One person's devices (kept for older callers; new code calls notify() with its category). */
export async function pushToEmail(email: string, msg: PushMessage, category: Category = "team") {
  return notify(email, category, msg);
}
