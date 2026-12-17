// Google Calendar for each Hub user, both ways:
//   Hub → Calendar: their booked/accepted appointments (Lead Desk) and the open houses they host are copied into their
//     calendar, and kept up to date: changed items are rewritten, cancelled or reassigned ones removed (only future
//     ones; the past is left alone). Runs every 15 minutes (cron "calendar-sync"), right after connecting, and on Sync now.
//   Calendar → Hub: their events can be read (Kohda: "what's on my day") and added (Kohda, behind a Confirm card).
// The connection is per Hub user, so connecting from Slack (a connect link) or from the Hub is the same thing.
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { createHash } from "node:crypto";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import * as cal from "../../integrations/google/calendar.client.js";
import * as google from "../../integrations/google/drive.client.js";
import { chicagoParts } from "../../shared/chicago.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, HttpError, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { open, seal } from "../../utils/secret-box.js";
import { deskLeads } from "../desk/desk.model.js";
import { driveConnections } from "../drive/drive.model.js";
import { openHouses } from "../open-houses/open-house.model.js";
import { type CalendarConnection, calendarConnections, calendarSyncedEvents } from "./calendar.model.js";

const PURPOSE = "calendar-refresh-token";
const TZ = "America/Chicago";
const DAY = 86_400_000;
const AHEAD_DAYS = 60;
const MAX_WRITES = 60; // per person per run: Google's per-user write limits; the rest follows next run

export const calendarGrant = (): google.GoogleGrant => ({
  scope: cal.CALENDAR_SCOPE,
  redirect: `${config.appUrl}/api/v1/calendar/callback`,
  missing: "Calendar access wasn't granted. Connect again and tick the Google Calendar box on Google's screen.",
});
export const calendarConfigured = google.driveConfigured; // the same Google sign-in client

const db = () => getOrm();
const email = (u: Pick<AuthUser, "email">) => u.email.toLowerCase();
const findConnection = async (userEmail: string) =>
  (await db().select().from(calendarConnections).where(eq(calendarConnections.userEmail, userEmail.toLowerCase())))[0];

// ---- Connection ---------------------------------------------------------------------------------------------

export async function mine(actor: AuthUser) {
  const c = await findConnection(email(actor));
  return {
    configured: calendarConfigured(),
    connection: c ? { googleEmail: c.googleEmail, syncHub: c.syncHub, connectedAt: c.connectedAt.getTime(), lastSyncAt: c.lastSyncAt?.getTime() ?? null, lastError: c.lastError } : null,
  };
}

export async function saveConnection(actor: AuthUser, code: string, verifier: string) {
  if (actor.role === "guest") throw forbidden("Guests can't connect a calendar.");
  const t = await google.exchangeCode(code, verifier, calendarGrant());
  const old = await findConnection(email(actor));
  await db().insert(calendarConnections)
    .values({ id: newId(), userEmail: email(actor), googleEmail: t.email, refreshToken: seal(t.refreshToken, PURPOSE), scope: t.scope })
    .onConflictDoUpdate({
      target: calendarConnections.userEmail,
      set: { googleEmail: t.email, refreshToken: seal(t.refreshToken, PURPOSE), scope: t.scope, lastError: null, connectedAt: new Date() },
    });
  // Another Google account now: the events copied into the old one stay there; start fresh in the new one.
  if (old && old.googleEmail !== t.email) {
    await db().delete(calendarSyncedEvents).where(eq(calendarSyncedEvents.userEmail, email(actor)));
    await revokeIfUnused(old.googleEmail, old.refreshToken);
  }
  await syncUser(email(actor)).catch(e => logger.warn("calendar: first sync failed", { error: String(e) }));
  return t.email;
}

export async function setSyncHub(actor: AuthUser, syncHub: boolean) {
  const c = await findConnection(email(actor));
  if (!c) throw badRequest("Google Calendar isn't connected.");
  await db().update(calendarConnections).set({ syncHub }).where(eq(calendarConnections.id, c.id));
  if (syncHub) await syncUser(c.userEmail).catch(() => undefined);
  return mine(actor);
}

/** Disconnect: the Hub forgets the calendar. Copied events stay in it unless `removeCopies`. */
export async function disconnect(actor: AuthUser, removeCopies = false) {
  const c = await findConnection(email(actor));
  if (!c) return { disconnected: false };
  let removed = 0;
  if (removeCopies) {
    const token = await tokenOf(c).catch(() => null);
    const copies = await db().select().from(calendarSyncedEvents).where(and(eq(calendarSyncedEvents.userEmail, c.userEmail), gte(calendarSyncedEvents.startsAt, new Date())));
    if (token) for (const s of copies) await cal.deleteEvent(token, s.googleEventId).then(() => removed++, () => undefined);
  }
  await db().delete(calendarSyncedEvents).where(eq(calendarSyncedEvents.userEmail, c.userEmail));
  await db().delete(calendarConnections).where(eq(calendarConnections.id, c.id));
  await revokeIfUnused(c.googleEmail, c.refreshToken);
  return { disconnected: true, removed };
}

/** Account deleted: the Hub forgets their calendar (copied events stay in their Google Calendar) and its links. */
export async function forgetUser(userEmail: string) {
  const e = userEmail.toLowerCase();
  const c = await findConnection(e);
  await db().delete(calendarSyncedEvents).where(eq(calendarSyncedEvents.userEmail, e));
  if (c) {
    await db().delete(calendarConnections).where(eq(calendarConnections.id, c.id));
    await revokeIfUnused(c.googleEmail, c.refreshToken);
  }
}

/** Google revokes a whole grant (Drive included: same sign-in client) when one token is revoked: only when no other
 *  Hub connection uses that Google account. */
async function revokeIfUnused(googleEmail: string, sealed: string) {
  const [drive] = await db().select({ id: driveConnections.id }).from(driveConnections).where(eq(driveConnections.googleEmail, googleEmail)).limit(1);
  const [other] = await db().select({ id: calendarConnections.id }).from(calendarConnections).where(eq(calendarConnections.googleEmail, googleEmail)).limit(1);
  if (!drive && !other) await google.revoke(open(sealed, PURPOSE)).catch(() => null);
}

async function tokenOf(c: CalendarConnection): Promise<string> {
  try {
    return await google.accessToken(open(c.refreshToken, PURPOSE));
  } catch (e) {
    if (e instanceof google.DriveError && e.reason === "invalid_grant") {
      await db().update(calendarConnections).set({ lastError: "Google no longer accepts this connection. Connect Google Calendar again." }).where(eq(calendarConnections.id, c.id));
      throw new HttpError(409, "calendar_reconnect", "Your Google Calendar connection stopped working. Connect it again (Settings › App connections).");
    }
    if (e instanceof google.DriveError) throw new HttpError(502, "calendar_unavailable", e.message);
    throw e;
  }
}

async function connected(actor: AuthUser) {
  const c = await findConnection(email(actor));
  if (!c) throw new HttpError(409, "calendar_not_connected", "Google Calendar isn't connected. Connect it in Settings › App connections, or ask Kohda for a connect link.");
  return { c, token: await tokenOf(c) };
}
const calendarError = (e: unknown): never => {
  if (e instanceof google.DriveError) throw new HttpError(e.status === 403 ? 403 : 502, "calendar_failed", e.message);
  throw e;
};

// ---- Calendar → Hub (reading, adding) -----------------------------------------------------------------------

export async function events(actor: AuthUser, from?: Date, to?: Date) {
  const start = from ?? new Date();
  const end = to ?? new Date(start.getTime() + 7 * DAY);
  if (!(end > start)) throw badRequest("`to` must be after `from`.");
  if (end.getTime() - start.getTime() > 62 * DAY) throw badRequest("Ask for at most 62 days at a time.");
  const { c, token } = await connected(actor);
  const items = await cal.listEvents(token, start, end).catch(calendarError);
  return {
    googleEmail: c.googleEmail,
    timeZone: TZ,
    events: items.map(e => ({
      id: e.id,
      title: e.summary ?? "(no title)",
      start: e.start.dateTime ?? e.start.date ?? null,
      end: e.end.dateTime ?? e.end.date ?? null,
      allDay: !e.start.dateTime,
      location: e.location ?? null,
      notes: e.description ? e.description.slice(0, 500) : null,
      fromHub: e.extendedProperties?.private?.hub === "spacematch",
      link: e.htmlLink ?? null,
    })),
  };
}

export type NewEvent = { title: string; start: string; end: string; location?: string; notes?: string };
export async function addEvent(actor: AuthUser, input: NewEvent) {
  const start = new Date(input.start);
  const end = new Date(input.end);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw badRequest("Give start and end as ISO date-times with an offset, e.g. 2026-12-18T14:00:00-06:00.");
  if (!(end > start)) throw badRequest("The end must be after the start.");
  if (end.getTime() - start.getTime() > 14 * DAY) throw badRequest("An event can be at most 14 days long.");
  const { token } = await connected(actor);
  const e = await cal.insertEvent(token, {
    summary: input.title,
    ...(input.notes ? { description: input.notes } : {}),
    ...(input.location ? { location: input.location } : {}),
    start: { dateTime: start.toISOString(), timeZone: TZ },
    end: { dateTime: end.toISOString(), timeZone: TZ },
  }).catch(calendarError);
  return { id: e.id, title: e.summary ?? input.title, start: e.start.dateTime ?? null, end: e.end.dateTime ?? null, link: e.htmlLink ?? null };
}

// ---- Hub → Calendar (copying) -------------------------------------------------------------------------------

export type HubItem = { source: "appointment" | "open_house"; sourceId: string; startsAt: number; body: cal.EventBody };
type Appointment = { id: string; stage: string; data: { name: string; phone?: string; email?: string; leadType?: string; apptStart?: number; apptMinutes?: number; apptKind?: string; apptLocation?: string; notes?: string } };
type OpenHouse = { id: string; address: string; date: string; start: string; end: string; notes: string | null };

const KINDS: Record<string, string> = { listing: "Listing appointment", phone: "Phone call", video: "Video call", office: "Office meeting", showing: "Showing" };
const mark = (source: HubItem["source"], id: string) => ({ private: { hub: "spacematch", source, id } });
/** Chicago wall-clock date + "HH:MM" → epoch ms. */
export function chicagoMs(date: string, hhmm: string) {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  const [h = 0, mi = 0] = hhmm.split(":").map(Number);
  const base = Date.UTC(y, m - 1, d, h, mi);
  return base - chicagoParts(base).off * 36e5;
}

/** What the person's calendar should hold from the Hub (pure: the sync compares it with what it wrote before). */
export function hubItems(appointments: Appointment[], houses: OpenHouse[]): HubItem[] {
  const app = config.appUrl;
  const items: HubItem[] = [];
  for (const a of appointments) {
    if (!["booked", "accepted"].includes(a.stage) || !a.data.apptStart) continue;
    const start = a.data.apptStart;
    const end = start + (a.data.apptMinutes ?? 60) * 60_000;
    const kind = KINDS[a.data.apptKind ?? ""] ?? "Appointment";
    const lines = [
      a.stage === "booked" ? "Waiting for you to accept in the Hub." : "",
      a.data.leadType ? `Lead: ${a.data.leadType}` : "",
      a.data.phone ? `Phone: ${a.data.phone}` : "",
      a.data.email ? `Email: ${a.data.email}` : "",
      a.data.notes ? `Notes: ${a.data.notes.slice(0, 1000)}` : "",
      `Open in the Hub: ${app}/appointments`,
    ].filter(Boolean);
    items.push({
      source: "appointment", sourceId: a.id, startsAt: start,
      body: {
        summary: `${kind}: ${a.data.name}`,
        description: lines.join("\n"),
        ...(a.data.apptLocation ? { location: a.data.apptLocation } : {}),
        start: { dateTime: new Date(start).toISOString(), timeZone: TZ },
        end: { dateTime: new Date(end).toISOString(), timeZone: TZ },
        extendedProperties: mark("appointment", a.id),
      },
    });
  }
  for (const h of houses) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(h.date) || !/^\d{1,2}:\d{2}$/.test(h.start) || !/^\d{1,2}:\d{2}$/.test(h.end)) continue;
    const local = (t: string) => `${h.date}T${t.padStart(5, "0")}:00`;
    items.push({
      source: "open_house", sourceId: h.id, startsAt: chicagoMs(h.date, h.start),
      body: {
        summary: `Open house: ${h.address}`,
        description: [h.notes ? h.notes.slice(0, 1000) : "", `Open in the Hub: ${app}/open-houses`].filter(Boolean).join("\n"),
        location: h.address,
        start: { dateTime: local(h.start), timeZone: TZ },
        end: { dateTime: local(h.end), timeZone: TZ },
        extendedProperties: mark("open_house", h.id),
      },
    });
  }
  return items;
}
export const fingerprint = (b: cal.EventBody) => createHash("sha256").update(JSON.stringify(b)).digest("hex").slice(0, 32);

export type Prior = { id: string; source: HubItem["source"]; sourceId: string; googleEventId: string; fingerprint: string; startsAt: Date };
export type Plan = { add: HubItem[]; replace: { item: HubItem; prior: Prior }[]; remove: Prior[]; forget: Prior[] };
/** What to do: add new items, replace changed ones, remove future copies of items that are gone, forget past ones. */
export function planSync(wanted: HubItem[], prior: Prior[], now = Date.now()): Plan {
  const key = (x: { source: string; sourceId: string }) => `${x.source}:${x.sourceId}`;
  const before = new Map(prior.map(p => [key(p), p]));
  const plan: Plan = { add: [], replace: [], remove: [], forget: [] };
  for (const item of wanted) {
    const p = before.get(key(item));
    before.delete(key(item));
    if (!p) plan.add.push(item);
    else if (p.fingerprint !== fingerprint(item.body)) plan.replace.push({ item, prior: p });
  }
  for (const p of before.values()) (p.startsAt.getTime() > now ? plan.remove : plan.forget).push(p);
  return plan;
}

/** One person's Hub items → their calendar. */
export async function syncUser(userEmail: string) {
  const c = await findConnection(userEmail);
  if (!c || !c.syncHub) return { skipped: true };
  const now = Date.now();
  const from = now - DAY;
  const to = now + AHEAD_DAYS * DAY;
  const day = (t: number) => { const p = chicagoParts(t); return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`; };
  try {
    const [appts, houses, prior] = await Promise.all([
      db().select().from(deskLeads).where(and(eq(deskLeads.agentEmail, c.userEmail), inArray(deskLeads.stage, ["booked", "accepted"]))),
      db().select().from(openHouses).where(and(eq(openHouses.hostEmail, c.userEmail), gte(openHouses.date, day(from)), lte(openHouses.date, day(to)))),
      db().select().from(calendarSyncedEvents).where(eq(calendarSyncedEvents.userEmail, c.userEmail)),
    ]);
    const wanted = hubItems(appts.filter(a => (a.data.apptStart ?? 0) >= from && (a.data.apptStart ?? 0) <= to), houses);
    const plan = planSync(wanted, prior);
    if (plan.forget.length) await db().delete(calendarSyncedEvents).where(inArray(calendarSyncedEvents.id, plan.forget.map(p => p.id)));
    if (!plan.add.length && !plan.replace.length && !plan.remove.length) {
      await db().update(calendarConnections).set({ lastSyncAt: new Date(), lastError: null }).where(eq(calendarConnections.id, c.id));
      return { added: 0, updated: 0, removed: 0 };
    }
    const token = await tokenOf(c);
    let writes = 0;
    const counts = { added: 0, updated: 0, removed: 0 };
    for (const p of plan.remove) {
      if (writes++ >= MAX_WRITES) break;
      await cal.deleteEvent(token, p.googleEventId);
      await db().delete(calendarSyncedEvents).where(eq(calendarSyncedEvents.id, p.id));
      counts.removed++;
    }
    for (const { item, prior: p } of plan.replace) {
      if ((writes += 2) > MAX_WRITES) break;
      await cal.deleteEvent(token, p.googleEventId);
      const e = await cal.insertEvent(token, item.body);
      await db().update(calendarSyncedEvents).set({ googleEventId: e.id, fingerprint: fingerprint(item.body), startsAt: new Date(item.startsAt) }).where(eq(calendarSyncedEvents.id, p.id));
      counts.updated++;
    }
    for (const item of plan.add) {
      if (writes++ >= MAX_WRITES) break;
      const e = await cal.insertEvent(token, item.body);
      await db().insert(calendarSyncedEvents).values({ id: newId(), userEmail: c.userEmail, source: item.source, sourceId: item.sourceId, googleEventId: e.id, fingerprint: fingerprint(item.body), startsAt: new Date(item.startsAt) })
        .onConflictDoNothing();
      counts.added++;
    }
    await db().update(calendarConnections).set({ lastSyncAt: new Date(), lastError: null }).where(eq(calendarConnections.id, c.id));
    return counts;
  } catch (e) {
    const message = e instanceof HttpError || e instanceof google.DriveError ? e.message : "Couldn't reach Google Calendar.";
    await db().update(calendarConnections).set({ lastError: message.slice(0, 300) }).where(eq(calendarConnections.id, c.id));
    throw e;
  }
}

export async function syncNow(actor: AuthUser) {
  const c = await findConnection(email(actor));
  if (!c) throw new HttpError(409, "calendar_not_connected", "Google Calendar isn't connected.");
  if (!c.syncHub) throw badRequest("Copying Hub items is off. Turn it on first.");
  try {
    return await syncUser(c.userEmail);
  } catch (e) {
    return calendarError(e);
  }
}

/** Cron "calendar-sync": everyone connected, one at a time (a failure is saved on that connection, never stops the rest). */
export async function syncAll() {
  if (!calendarConfigured()) return { skipped: "not configured" };
  const rows = await db().select({ userEmail: calendarConnections.userEmail }).from(calendarConnections).where(eq(calendarConnections.syncHub, true));
  let ok = 0;
  let failed = 0;
  for (const r of rows) {
    await syncUser(r.userEmail).then(() => ok++, e => { failed++; logger.warn("calendar: sync failed", { error: String((e as Error)?.message ?? e).slice(0, 200) }); });
  }
  return { people: rows.length, ok, failed };
}

export const configuredOrThrow = () => {
  if (!calendarConfigured()) throw serviceUnavailable("Google sign-in isn't set up on this Hub yet.");
};
