// Admin "View as" an account that asked to be deleted, before deciding what to do with it.
//
// How it stays safe:
//  - Only admins, only accounts with a pending deletion request, never another admin's account.
//  - The token is shown once and only its SHA-256 is stored. It works only together with the same admin's own
//    sign-in cookie in that browser, so a leaked token alone does nothing.
//  - Read-only: the API refuses every change while viewing (see middlewares/auth.ts).
//  - One browser tab: the agent app keeps the token in sessionStorage (gone when the tab or browser closes) and
//    tells the API when the tab closes. If that message is lost, the token expires after IDLE_MS without use;
//    it never lives longer than MAX_MS.
//  - Every session stays in view_as_sessions as the audit log (who, whom, when, how it ended).
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { logger } from "../../utils/logger.js";
import type { AuthUser } from "../../types/auth.js";
import { ROLES, type Role } from "../../types/auth.js";
import { badRequest, notFound, unauthorized } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { users, type ViewAsRow, viewAsSessions } from "./user.model.js";

export const IDLE_MS = 10 * 60_000; // the tab pings every minute; a closed tab stops pinging
export const MAX_MS = 2 * 3600_000;
const TOUCH_EVERY_MS = 30_000;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const tokenShape = /^[A-Za-z0-9_-]{43}$/;

export async function startViewAs(admin: AuthUser, userId: string): Promise<{ token: string; expiresInMinutes: number }> {
  const db = getOrm();
  const [target] = await db.select().from(users).where(eq(users.id, userId));
  if (!target) throw notFound("User not found.");
  if (target.id === admin.id) throw badRequest("That's your own account.");
  if (target.role === "admin") throw badRequest("Admin accounts can't be viewed this way.");
  if (!target.deletionRequestedAt) throw badRequest("Only accounts that asked to be deleted can be viewed.");
  const token = randomBytes(32).toString("base64url");
  await db.transaction(async tx => {
    // One open view per admin and account: a new one replaces the old.
    await tx.update(viewAsSessions).set({ endedAt: new Date(), endReason: "replaced" })
      .where(and(eq(viewAsSessions.adminId, admin.id), eq(viewAsSessions.userId, target.id), isNull(viewAsSessions.endedAt)));
    await tx.insert(viewAsSessions).values({
      id: newId(), tokenHash: hash(token), adminId: admin.id, adminEmail: admin.email.toLowerCase(), userId: target.id, userEmail: target.email,
    });
  });
  logger.info("View as started", { admin: admin.email, user: target.email });
  return { token, expiresInMinutes: IDLE_MS / 60_000 };
}

const expired = (s: ViewAsRow, now: number) => now - s.lastSeenAt.getTime() > IDLE_MS || now - s.createdAt.getTime() > MAX_MS;

/** For requireAuth: the viewed account behind a token, if `admin` (the signed-in admin) started it and it's still live. */
export async function resolveViewAs(token: string, admin: AuthUser): Promise<{ user: AuthUser; session: ViewAsRow }> {
  const ended = () => unauthorized("This view has ended. Open it again from the admin panel.");
  if (!tokenShape.test(token) || admin.role !== "admin") throw ended();
  const db = getOrm();
  const [s] = await db.select().from(viewAsSessions).where(eq(viewAsSessions.tokenHash, hash(token)));
  if (!s || s.endedAt || s.adminId !== admin.id) throw ended();
  const now = Date.now();
  if (expired(s, now)) {
    await db.update(viewAsSessions).set({ endedAt: new Date(), endReason: "expired" }).where(eq(viewAsSessions.id, s.id));
    throw ended();
  }
  const [u] = await db.select().from(users).where(eq(users.id, s.userId));
  if (!u) throw ended();
  if (now - s.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
    await db.update(viewAsSessions).set({ lastSeenAt: new Date() }).where(eq(viewAsSessions.id, s.id));
  }
  const role = ROLES.includes(u.role as Role) ? (u.role as Role) : "guest";
  return { user: { id: u.id, email: u.email, name: u.name, role }, session: s };
}

const CLOSE_GRACE_MS = 15_000;

/**
 * Needs only the token (a closing tab sends it with sendBeacon).
 * "ended" (the admin pressed End view): the token stops working now.
 * "closed" (the tab is going away): it expires in CLOSE_GRACE_MS unless used again, because a page reload also
 * sends this and then carries on in the same tab. A closed tab never uses it again, so it expires.
 */
export async function endViewAs(token: string, reason: "closed" | "ended" = "closed") {
  if (!tokenShape.test(token)) return { ok: true };
  const open = and(eq(viewAsSessions.tokenHash, hash(token)), isNull(viewAsSessions.endedAt));
  if (reason === "ended") await getOrm().update(viewAsSessions).set({ endedAt: new Date(), endReason: "ended" }).where(open);
  else await getOrm().update(viewAsSessions).set({ lastSeenAt: new Date(Date.now() - IDLE_MS + CLOSE_GRACE_MS) }).where(open);
  return { ok: true };
}

/** Every open view of an account ends (it was restored or deleted). */
export async function endViewsOf(userId: string, reason: string) {
  await getOrm().update(viewAsSessions).set({ endedAt: new Date(), endReason: reason })
    .where(and(eq(viewAsSessions.userId, userId), isNull(viewAsSessions.endedAt)));
}

/** Admin panel: who viewed this account. */
export async function viewHistory(userId: string) {
  const rows = await getOrm().select().from(viewAsSessions).where(eq(viewAsSessions.userId, userId));
  return rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 20)
    .map(r => ({ adminEmail: r.adminEmail, startedAt: r.createdAt, lastSeenAt: r.lastSeenAt, endedAt: r.endedAt, endReason: r.endReason }));
}
