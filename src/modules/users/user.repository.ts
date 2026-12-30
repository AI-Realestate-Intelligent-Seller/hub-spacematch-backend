// All database queries for users, invitations and access links. Only the users module services call this file.
import { and, asc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { forgetUserSessions } from "../../integrations/cache/auth-cache.js";
import { accounts, sessions } from "../auth/auth.model.js";
import { type AccessLinkRow, type InvitationRow, type UserRow, userAccessLinks, userInvitations, users } from "./user.model.js";

export type Role = UserRow["role"];
export type Status = UserRow["status"];

export async function findUserById(id: string): Promise<UserRow | undefined> {
  const [row] = await getOrm().select().from(users).where(eq(users.id, id)).limit(1);
  return row;
}

export async function findUserByEmail(email: string): Promise<UserRow | undefined> {
  const [row] = await getOrm().select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
  return row;
}

export async function findUsersByEmails(emails: string[]): Promise<UserRow[]> {
  return emails.length ? getOrm().select().from(users).where(inArray(users.email, emails.map(e => e.toLowerCase()))) : [];
}

export async function listUsers(filter: { role?: Role; status?: Status }): Promise<UserRow[]> {
  const where: SQL[] = [];
  if (filter.role) where.push(eq(users.role, filter.role));
  if (filter.status) where.push(eq(users.status, filter.status));
  return getOrm()
    .select()
    .from(users)
    .where(where.length ? and(...where) : undefined)
    .orderBy(asc(users.name));
}

export async function updateUser(
  id: string,
  patch: Partial<Pick<UserRow, "name" | "phone" | "title" | "licenseNo" | "preferredLanguages" | "bio" | "photoKey" | "driveFolderId" | "role" | "status" | "removedAt" | "lastLoginAt" | "addedBy" | "onboardedAt" | "tourCompletedAt" | "deletionRequestedAt" | "deletionReason" | "brokerId" | "brokerStatus" | "brokerageName" | "brokeragePhone">>,
): Promise<UserRow | undefined> {
  const [row] = await getOrm().update(users).set(patch).where(eq(users.id, id)).returning();
  // Role, status, name… are in the cached signed-in user: drop it (a login time alone changes nothing there).
  if (Object.keys(patch).some(field => field !== "lastLoginAt")) await forgetUserSessions(id);
  return row;
}

/** The stored password hash for an email (email + password account), or undefined. */
export async function findPasswordHashByEmail(email: string): Promise<string | undefined> {
  const [row] = await getOrm()
    .select({ password: accounts.password })
    .from(accounts)
    .innerJoin(users, eq(users.id, accounts.userId))
    .where(and(eq(users.email, email.toLowerCase()), eq(accounts.providerId, "credential")))
    .limit(1);
  return row?.password ?? undefined;
}

/** Marks an email as confirmed (used by the operator CLI, which is trusted). */
export async function setEmailVerified(email: string): Promise<UserRow | undefined> {
  const [row] = await getOrm()
    .update(users)
    .set({ emailVerified: true })
    .where(eq(users.email, email.toLowerCase()))
    .returning();
  if (row) await forgetUserSessions(row.id);
  return row;
}

/** Signs a user out everywhere (used when an admin removes them). */
export async function deleteSessionsForUser(userId: string): Promise<number> {
  const rows = await getOrm().delete(sessions).where(eq(sessions.userId, userId)).returning({ id: sessions.id });
  await forgetUserSessions(userId); // else a cached sign-in keeps working for up to a minute
  return rows.length;
}

export async function findOpenInvitation(email: string): Promise<InvitationRow | undefined> {
  const [row] = await getOrm()
    .select()
    .from(userInvitations)
    .where(and(eq(userInvitations.email, email.toLowerCase()), isNull(userInvitations.revokedAt)))
    .limit(1);
  return row;
}

export async function listInvitations(): Promise<InvitationRow[]> {
  return getOrm().select().from(userInvitations).orderBy(asc(userInvitations.email));
}

/** Creates or re-opens an invitation (idempotent: used by the admin screen and the seed). */
/** Any invitation for this email (open, accepted or revoked). */
export async function findInvitation(email: string): Promise<InvitationRow | undefined> {
  const [row] = await getOrm().select().from(userInvitations).where(eq(userInvitations.email, email.toLowerCase())).limit(1);
  return row;
}

export async function upsertInvitation(input: { email: string; role: Role; invitedBy: string; name?: string; note?: string; brokerId?: string | null }): Promise<InvitationRow> {
  const email = input.email.toLowerCase();
  const [row] = await getOrm()
    .insert(userInvitations)
    .values({ email, role: input.role, invitedBy: input.invitedBy, name: input.name, note: input.note, brokerId: input.brokerId ?? null })
    .onConflictDoUpdate({
      target: userInvitations.email,
      set: { role: input.role, invitedBy: input.invitedBy, name: input.name ?? null, note: input.note ?? null, brokerId: input.brokerId ?? null, revokedAt: null },
    })
    .returning();
  return row!;
}

export async function markInvitationAccepted(email: string): Promise<void> {
  await getOrm()
    .update(userInvitations)
    .set({ acceptedAt: new Date() })
    .where(and(eq(userInvitations.email, email.toLowerCase()), isNull(userInvitations.acceptedAt)));
}

export async function revokeInvitation(email: string): Promise<InvitationRow | undefined> {
  const [row] = await getOrm()
    .update(userInvitations)
    .set({ revokedAt: new Date() })
    .where(eq(userInvitations.email, email.toLowerCase()))
    .returning();
  return row;
}

// ---------- One-time access links (invite / reset) ----------

export async function insertAccessLink(values: typeof userAccessLinks.$inferInsert): Promise<void> {
  await getOrm().insert(userAccessLinks).values(values);
}

export async function findAccessLinkByHash(tokenHash: string): Promise<AccessLinkRow | undefined> {
  const [row] = await getOrm().select().from(userAccessLinks).where(eq(userAccessLinks.tokenHash, tokenHash)).limit(1);
  return row;
}

/** Marks one link used. Returns false when it was already used (two tabs, double submit). */
export async function useAccessLink(id: string): Promise<boolean> {
  const rows = await getOrm()
    .update(userAccessLinks)
    .set({ usedAt: new Date() })
    .where(and(eq(userAccessLinks.id, id), isNull(userAccessLinks.usedAt)))
    .returning({ id: userAccessLinks.id });
  return rows.length > 0;
}

/** Ends every unused link for an email (a new link replaces the old ones; revoking an invitation). */
export async function expireAccessLinks(email: string): Promise<void> {
  await getOrm()
    .update(userAccessLinks)
    .set({ usedAt: new Date() })
    .where(and(eq(userAccessLinks.email, email.toLowerCase()), isNull(userAccessLinks.usedAt)));
}

/** Permanent delete: the person's own data, then the user row (sessions, logins, FUB/dotloop connections,
 *  past clients… go with it by foreign key; team records keep their name/email). */
export async function deletePersonalData(userId: string, email: string): Promise<void> {
  const e = email.toLowerCase();
  const [{ pushSubscriptions }, { notificationPrefs }, { driveConnections }, { connectLinks }, { dailyClientSnapshots, dailyClientTouches }] = await Promise.all([
    import("../announcements/announcement.model.js"),
    import("../notifications/notification.model.js"),
    import("../drive/drive.model.js"),
    import("../connect-links/connect-link.model.js"),
    import("../daily-clients/daily-client.model.js"),
  ]);
  await getOrm().transaction(async tx => {
    await tx.delete(dailyClientSnapshots).where(eq(dailyClientSnapshots.agentEmail, e));
    await tx.delete(dailyClientTouches).where(eq(dailyClientTouches.agentEmail, e));
    await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userEmail, e));
    await tx.delete(notificationPrefs).where(eq(notificationPrefs.userEmail, e));
    await tx.delete(driveConnections).where(and(eq(driveConnections.userEmail, e), eq(driveConnections.kind, "agent")));
    await tx.delete(userAccessLinks).where(eq(userAccessLinks.email, e));
    await tx.delete(connectLinks).where(eq(connectLinks.userId, userId));
    await tx.delete(userInvitations).where(eq(userInvitations.email, e));
    await tx.delete(users).where(eq(users.id, userId));
  });
  await forgetUserSessions(userId);
}

/** Claims the welcome email for this user: true only the first time (so it is never sent twice). */
export async function claimWelcome(userId: string): Promise<UserRow | undefined> {
  const [row] = await getOrm().update(users).set({ welcomeSentAt: new Date() })
    .where(and(eq(users.id, userId), isNull(users.welcomeSentAt))).returning();
  return row;
}

export async function unclaimWelcome(userId: string): Promise<void> {
  await getOrm().update(users).set({ welcomeSentAt: null }).where(eq(users.id, userId));
}
