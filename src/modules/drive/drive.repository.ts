// All database queries for Drive connections.
import { and, count, eq } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import { type DriveConnection, driveConnections } from "./drive.model.js";
import { calendarConnections } from "../calendar/calendar.model.js";

export async function findOwner(): Promise<DriveConnection | undefined> {
  const [row] = await getOrm().select().from(driveConnections).where(eq(driveConnections.kind, "owner")).limit(1);
  return row;
}

export async function findAgent(email: string): Promise<DriveConnection | undefined> {
  const [row] = await getOrm()
    .select()
    .from(driveConnections)
    .where(and(eq(driveConnections.kind, "agent"), eq(driveConnections.userEmail, email.toLowerCase())))
    .limit(1);
  return row;
}

export async function upsert(values: Pick<DriveConnection, "kind" | "userEmail" | "googleEmail" | "refreshToken" | "scope">): Promise<void> {
  await getOrm()
    .insert(driveConnections)
    .values({ id: newId(), ...values })
    .onConflictDoUpdate({
      target: [driveConnections.kind, driveConnections.userEmail],
      set: { googleEmail: values.googleEmail, refreshToken: values.refreshToken, scope: values.scope, connectedAt: new Date(), updatedAt: new Date() },
    });
}

export async function remove(id: string): Promise<void> {
  await getOrm().delete(driveConnections).where(eq(driveConnections.id, id));
}

/** Hub connections (Drive, and Calendar: same Google sign-in client) still using this Google account. */
export async function countGoogleConnections(email: string): Promise<number> {
  const [row] = await getOrm().select({ total: count() }).from(driveConnections).where(eq(driveConnections.googleEmail, email));
  const [cal] = await getOrm().select({ total: count() }).from(calendarConnections).where(eq(calendarConnections.googleEmail, email));
  return (row?.total ?? 0) + (cal?.total ?? 0);
}
