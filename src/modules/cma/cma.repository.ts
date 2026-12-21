// All database queries for CMA requests. Only cma.service.ts calls this file.
import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import { type CmaRequestRow, cmaRequests, type NewCmaRequestRow } from "./cma.model.js";

export async function listAll(limit = 200): Promise<CmaRequestRow[]> {
  return getOrm().select().from(cmaRequests).orderBy(desc(cmaRequests.createdAt)).limit(limit);
}

export async function listForUser(userId: string, email: string, limit = 200): Promise<CmaRequestRow[]> {
  // Their own submissions (by account or by email), plus CMAs the office submitted for them as the
  // agent (matched on the agent's email, never on a display name).
  const mine = or(eq(cmaRequests.userId, userId), eq(cmaRequests.submittedByEmail, email), sql`lower(${cmaRequests.agentEmail}) = ${email}`);
  return getOrm().select().from(cmaRequests).where(mine).orderBy(desc(cmaRequests.createdAt)).limit(limit);
}

export async function listSince(since: Date): Promise<Pick<CmaRequestRow, "agentName" | "agentEmail" | "status" | "statusNote">[]> {
  return getOrm()
    .select({ agentName: cmaRequests.agentName, agentEmail: cmaRequests.agentEmail, status: cmaRequests.status, statusNote: cmaRequests.statusNote })
    .from(cmaRequests)
    .where(gte(cmaRequests.createdAt, since));
}

export async function listByStatus(statuses: string[], limit = 500): Promise<CmaRequestRow[]> {
  return getOrm().select().from(cmaRequests).where(inArray(cmaRequests.status, statuses)).orderBy(cmaRequests.createdAt).limit(limit);
}

export async function findRequest(id: string): Promise<CmaRequestRow | undefined> {
  const [row] = await getOrm().select().from(cmaRequests).where(eq(cmaRequests.id, id)).limit(1);
  return row;
}

export async function insertRequest(values: Omit<NewCmaRequestRow, "id">): Promise<CmaRequestRow> {
  const [row] = await getOrm()
    .insert(cmaRequests)
    .values({ id: newId(), ...values })
    .returning();
  return row!;
}

export async function updateRequest(id: string, patch: Partial<Omit<NewCmaRequestRow, "id" | "createdAt">>): Promise<CmaRequestRow> {
  const [row] = await getOrm()
    .update(cmaRequests)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(cmaRequests.id, id)))
    .returning();
  return row!;
}

export async function decidePendingRequest(
  id: string, status: "submitted" | "failed", statusNote: string,
): Promise<boolean> {
  const [updated] = await getOrm()
    .update(cmaRequests)
    .set({ status, statusNote, updatedAt: new Date() })
    .where(and(eq(cmaRequests.id, id), eq(cmaRequests.status, "approval")))
    .returning({ id: cmaRequests.id });
  return Boolean(updated);
}

/** Every request still waiting for approval goes into the queue (limits turned off). */
export async function releaseWaitingRequests(statusNote: string): Promise<number> {
  const rows = await getOrm()
    .update(cmaRequests)
    .set({ status: "submitted", statusNote, updatedAt: new Date() })
    .where(eq(cmaRequests.status, "approval"))
    .returning({ id: cmaRequests.id });
  return rows.length;
}

/** Latest request for this street (case-insensitive), optionally only ones this agent submitted. */
export async function latestForStreet(street: string, submittedByEmail?: string): Promise<CmaRequestRow | undefined> {
  const where = submittedByEmail
    ? and(sql`lower(${cmaRequests.street}) = ${street.toLowerCase()}`, eq(cmaRequests.submittedByEmail, submittedByEmail))
    : sql`lower(${cmaRequests.street}) = ${street.toLowerCase()}`;
  const [row] = await getOrm().select().from(cmaRequests).where(where).orderBy(desc(cmaRequests.createdAt)).limit(1);
  return row;
}
