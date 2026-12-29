// Phone / browser notifications (Web Push) for the whole Hub. Every feature calls notify() next to its
// email; it never throws, so a push problem can't break the feature that sent it.
//
// A person gets a notification when: VAPID keys are set (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY), they
// turned notifications on for that device (Settings → Notifications, or the Announcements page), and
// they haven't switched that kind off. Devices the push service says are gone are deleted.
import { and, eq, inArray } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { hubLink } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { notificationsReminderEmail } from "../../integrations/email/templates/notifications-reminder.js";
import { type PushMessage, sendPush } from "../../integrations/push/push.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { pushSubscriptions } from "../announcements/announcement.model.js";
import * as users from "../users/user.repository.js";
import { notificationPrefs } from "./notification.model.js";
import { can } from "../../shared/permissions.js";

export const CATEGORIES = {
  leads: { label: "New leads", description: "A new lead or form for you, a lead replied, an appointment was booked, someone opened your Why SpaceMatch page" },
  followups: { label: "Follow-up reminders", description: "Morning list of follow-ups due and quiet hot leads, and a late-afternoon nudge for the ones still open" },
  cma: { label: "CMAs", description: "Your CMA is ready, needs more info, or the market moved" },
  listings: { label: "Listings", description: "Showing feedback, the seller approved the plan, ad orders" },
  orders: { label: "Orders", description: "Reels, postcards and seller lists: ready, shipped or needing you" },
  team: { label: "Help & team", description: "Help requests, replies to your ideas and templates, things to approve" },
  announcements: { label: "Announcements", description: "New posts on the team board" },
} as const;
export type Category = keyof typeof CATEGORIES;
const CATEGORY_IDS = Object.keys(CATEGORIES) as Category[];

const db = () => getOrm();
const lower = (e: string) => e.trim().toLowerCase();
const isStaff = (u: AuthUser) => can(u, "notifications.manage");

async function mutedBy(emails: string[]): Promise<Map<string, Set<string>>> {
  if (!emails.length) return new Map();
  const rows = await db().select().from(notificationPrefs).where(inArray(notificationPrefs.userEmail, emails));
  return new Map(rows.map(r => [r.userEmail, new Set(r.muted)]));
}

/** Of these people, who muted this kind (emails, lower-case). For senders that also email. */
export async function mutedFor(emails: string[], category: Category): Promise<Set<string>> {
  const muted = await mutedBy([...new Set(emails.map(lower))]);
  return new Set([...muted].filter(([, kinds]) => kinds.has(category)).map(([email]) => email));
}

type Device = { id: string; userEmail: string; endpoint: string; p256dh: string; auth: string };

async function deliver(devices: Device[], msg: PushMessage, ttlSeconds: number) {
  if (!devices.length) return { sent: 0, devices: 0, configured: config.push.isConfigured };
  const r = await sendPush(devices, msg, ttlSeconds);
  if (!r.configured) return { sent: 0, devices: devices.length, configured: false };
  if (r.gone.length) await db().delete(pushSubscriptions).where(inArray(pushSubscriptions.endpoint, r.gone));
  const delivered = devices.filter(d => !r.gone.includes(d.endpoint)).map(d => d.id);
  if (delivered.length) await db().update(pushSubscriptions).set({ lastSentAt: new Date() }).where(inArray(pushSubscriptions.id, delivered));
  return { sent: r.sent, devices: devices.length, configured: true };
}

const deviceCols = {
  id: pushSubscriptions.id,
  userEmail: pushSubscriptions.userEmail,
  endpoint: pushSubscriptions.endpoint,
  p256dh: pushSubscriptions.p256dh,
  auth: pushSubscriptions.auth,
};

/** Notify these people (emails) on every device they turned on, unless they muted this kind.
 *  `url` is the Hub page the notification opens. Never throws. */
export async function notify(to: string | (string | null | undefined)[], category: Category, msg: PushMessage, ttlSeconds = 3600) {
  try {
    const emails = [...new Set((Array.isArray(to) ? to : [to]).filter((e): e is string => !!e).map(lower))];
    if (!emails.length || !config.push.isConfigured) return { sent: 0 };
    const muted = await mutedBy(emails);
    const wanted = emails.filter(e => !muted.get(e)?.has(category));
    if (!wanted.length) return { sent: 0 };
    const devices = await db().select(deviceCols).from(pushSubscriptions).where(inArray(pushSubscriptions.userEmail, wanted));
    return await deliver(devices, msg, ttlSeconds);
  } catch (e) {
    logger.warn("notify failed", { category, error: String(e).slice(0, 200) });
    return { sent: 0 };
  }
}

/** Everyone with a device on (announcements, admin "send to everyone"), minus those who muted it. */
export async function notifyEveryone(category: Category, msg: PushMessage, ttlSeconds = 86_400) {
  try {
    const devices = await db().select(deviceCols).from(pushSubscriptions);
    const muted = await mutedBy([...new Set(devices.map(d => d.userEmail))]);
    return await deliver(devices.filter(d => !muted.get(d.userEmail)?.has(category)), msg, ttlSeconds);
  } catch (e) {
    logger.warn("notifyEveryone failed", { category, error: String(e).slice(0, 200) });
    return { sent: 0, devices: 0, configured: config.push.isConfigured };
  }
}

// ---- The signed-in person's settings ----------------------------------------------------------------

export async function mine(actor: AuthUser) {
  const email = lower(actor.email);
  const muted = (await mutedBy([email])).get(email) ?? new Set<string>();
  const devices = await db()
    .select({ id: pushSubscriptions.id, device: pushSubscriptions.device, createdAt: pushSubscriptions.createdAt, lastSentAt: pushSubscriptions.lastSentAt })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userEmail, email));
  return {
    configured: config.push.isConfigured,
    vapidKey: config.push.publicKey ?? null,
    categories: CATEGORY_IDS.map(id => ({ id, ...CATEGORIES[id], on: !muted.has(id) })),
    devices,
  };
}

export async function setCategory(actor: AuthUser, category: string, on: boolean) {
  if (!CATEGORY_IDS.includes(category as Category)) throw badRequest("Unknown notification type.");
  const email = lower(actor.email);
  const current = (await mutedBy([email])).get(email) ?? new Set<string>();
  if (on) current.delete(category);
  else current.add(category);
  const muted = [...current];
  await db().insert(notificationPrefs).values({ userEmail: email, muted }).onConflictDoUpdate({ target: notificationPrefs.userEmail, set: { muted } });
  return mine(actor);
}

/** Remembers when they last turned notifications on, for the admin panel (it outlives the device's row). */
export async function recordEnabled(email: string) {
  const lastEnabledAt = new Date();
  await db().insert(notificationPrefs).values({ userEmail: lower(email), lastEnabledAt })
    .onConflictDoUpdate({ target: notificationPrefs.userEmail, set: { lastEnabledAt } });
}

/** This browser/phone turned notifications on. The same device signing in as someone else moves to them. */
export async function addDevice(actor: AuthUser, d: { endpoint: string; p256dh: string; auth: string; device?: string }) {
  const values = { userEmail: lower(actor.email), endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth, device: d.device?.slice(0, 80) ?? null };
  // Turning on a device that is already on for them isn't a new "enabled".
  const [already] = await db().select({ id: pushSubscriptions.id }).from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.endpoint, d.endpoint), eq(pushSubscriptions.userEmail, values.userEmail)));
  await db()
    .insert(pushSubscriptions)
    .values({ id: newId(), ...values })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { ...values, updatedAt: new Date() } });
  if (!already) await recordEnabled(values.userEmail);
  return mine(actor);
}

/** Turn off one device: this one (by endpoint, e.g. on sign-out) or one from the list (by id). */
export async function removeDevice(actor: AuthUser, by: { endpoint?: string; id?: string }) {
  const email = lower(actor.email);
  if (by.endpoint) await db().delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, by.endpoint), eq(pushSubscriptions.userEmail, email)));
  else if (by.id) await db().delete(pushSubscriptions).where(and(eq(pushSubscriptions.id, by.id), eq(pushSubscriptions.userEmail, email)));
  return mine(actor);
}

/** "Send me a test": every device of mine, whatever is muted. */
export async function sendTest(actor: AuthUser) {
  if (!config.push.isConfigured) throw badRequest("Notifications aren't set up on this Hub yet (VAPID keys).");
  const devices = await db().select(deviceCols).from(pushSubscriptions).where(eq(pushSubscriptions.userEmail, lower(actor.email)));
  if (!devices.length) throw badRequest("Turn notifications on for this device first.");
  return deliver(devices, { title: "Test from SpaceMatch Hub", body: "Notifications work on this device.", url: "/settings#notifications" }, 600);
}

// ---- Staff (admin panel) ----------------------------------------------------------------------------

/** Who has notifications on, and how many devices. */
export async function overview(actor: AuthUser) {
  if (!isStaff(actor)) throw forbidden();
  const [devices, prefs, people] = await Promise.all([
    db().select({ userEmail: pushSubscriptions.userEmail, device: pushSubscriptions.device, createdAt: pushSubscriptions.createdAt, lastSentAt: pushSubscriptions.lastSentAt }).from(pushSubscriptions),
    db().select().from(notificationPrefs),
    users.listUsers({ status: "active" }),
  ]);
  const saved = new Map(prefs.map(p => [p.userEmail, p]));
  const rows = people.map(u => {
    const mine = devices.filter(d => d.userEmail === lower(u.email));
    return {
      email: lower(u.email),
      name: u.name,
      role: u.role,
      devices: mine.length,
      deviceNames: mine.map(d => d.device ?? "Browser"),
      lastSentAt: mine.reduce<Date | null>((a, d) => (d.lastSentAt && (!a || d.lastSentAt > a) ? d.lastSentAt : a), null),
      lastEnabledAt: saved.get(lower(u.email))?.lastEnabledAt ?? null,
      muted: saved.get(lower(u.email))?.muted ?? [],
    };
  });
  return {
    configured: config.push.isConfigured,
    totals: { devices: devices.length, people: rows.filter(r => r.devices > 0).length, active: rows.length },
    categories: CATEGORY_IDS.map(id => ({ id, label: CATEGORIES[id].label })),
    rows: rows.sort((a, b) => b.devices - a.devices || a.name.localeCompare(b.name)),
  };
}

/** Email someone who has notifications off, with a link to the setting. */
export async function remind(actor: AuthUser, to: string): Promise<{ email: string; emailSent: boolean; emailError: string | null }> {
  if (!isStaff(actor)) throw forbidden();
  const user = await users.findUserByEmail(lower(to));
  if (!user || user.status !== "active") throw notFound("No active account with that email.");
  const [device] = await db().select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userEmail, lower(user.email))).limit(1);
  if (device) throw badRequest(`${user.name} already has notifications on.`);
  const r = await sendMail(notificationsReminderEmail({ to: user.email, name: user.name, settingsUrl: hubLink("/settings#notifications") }));
  logger.info("notifications reminder", { by: actor.email, to: user.email, status: r.status });
  return { email: user.email, emailSent: r.status === "sent", emailError: r.status === "failed" ? r.error : r.status === "logged" ? "Email sending is off on this server." : null };
}

/** Admin/ops: send a notification to everyone, a role, or one person. Mutes don't apply (it's direct). */
export async function send(actor: AuthUser, a: { to: string; title: string; body: string; url?: string }) {
  if (!isStaff(actor)) throw forbidden();
  if (!config.push.isConfigured) throw badRequest("Notifications aren't set up on this Hub yet (VAPID keys).");
  const msg = { title: a.title, body: a.body, url: a.url || "/" };
  let emails: string[];
  if (a.to === "everyone") emails = (await users.listUsers({ status: "active" })).map(u => lower(u.email));
  else if (a.to.startsWith("role:")) {
    const role = a.to.slice(5);
    emails = (await users.listUsers({ status: "active" })).filter(u => u.role === role).map(u => lower(u.email));
  } else emails = [lower(a.to)];
  const devices = emails.length ? await db().select(deviceCols).from(pushSubscriptions).where(inArray(pushSubscriptions.userEmail, emails)) : [];
  const r = await deliver(devices, msg, 86_400);
  logger.info("notification sent by staff", { by: actor.email, to: a.to, devices: r.devices, sent: r.sent });
  return { people: emails.length, devices: r.devices, sent: r.sent };
}
