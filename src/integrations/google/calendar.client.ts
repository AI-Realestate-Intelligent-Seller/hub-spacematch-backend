// The few Google Calendar v3 calls the Hub needs, on the person's primary calendar. Scope calendar.events: their
// events only (read, add, change, delete), not calendar settings or sharing.
import { z } from "zod";
import { DriveError } from "./drive.client.js";

export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

/** A time: dateTime (with an offset, or local plus timeZone) for timed events, date (YYYY-MM-DD) for all-day ones. */
export type When = { dateTime?: string; date?: string; timeZone?: string };
export type EventBody = {
  summary: string;
  description?: string;
  location?: string;
  start: When;
  end: When;
  extendedProperties?: { private: Record<string, string> };
};

const eventSchema = z.object({
  id: z.string(),
  status: z.string().optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  htmlLink: z.string().optional(),
  start: z.object({ dateTime: z.string().optional(), date: z.string().optional() }).default({}),
  end: z.object({ dateTime: z.string().optional(), date: z.string().optional() }).default({}),
  extendedProperties: z.object({ private: z.record(z.string(), z.string()).optional() }).optional(),
});
export type CalendarEvent = z.infer<typeof eventSchema>;

async function call(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (r.ok || r.status === 404 || r.status === 410) return r;
  const j = (await r.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
  const reason = j.error?.errors?.[0]?.reason;
  const message = r.status === 403 && reason === "insufficientPermissions"
    ? "Calendar access wasn't granted. Connect Google Calendar again and tick the calendar box."
    : `Google Calendar: ${j.error?.message ?? `error ${r.status}`}`;
  throw new DriveError(message, r.status, reason);
}

/** Events between two times, recurring ones expanded, in start order (at most 250). */
export async function listEvents(token: string, timeMin: Date, timeMax: Date): Promise<CalendarEvent[]> {
  const q = new URLSearchParams({ timeMin: timeMin.toISOString(), timeMax: timeMax.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "250" });
  const r = await call(token, `${API}?${q}`);
  const j = z.object({ items: z.array(eventSchema).default([]) }).parse(await r.json());
  return j.items.filter(e => e.status !== "cancelled");
}

export async function insertEvent(token: string, body: EventBody): Promise<CalendarEvent> {
  const r = await call(token, API, { method: "POST", body: JSON.stringify(body) });
  if (!r.ok) throw new DriveError("Google Calendar couldn't add the event.", r.status);
  return eventSchema.parse(await r.json());
}

/** Deletes an event; already gone is fine. */
export async function deleteEvent(token: string, id: string): Promise<void> {
  await call(token, `${API}/${encodeURIComponent(id)}`, { method: "DELETE" });
}
