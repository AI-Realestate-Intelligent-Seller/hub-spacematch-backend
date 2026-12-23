// All database queries for rental availability. Only rental-inventory.service.ts calls this file.
import { and, asc, count, eq, isNull, lt, or } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import { type NewRentalSourceRow, type RentalSourceRow, rentalInventorySources as t } from "./rental-inventory.model.js";

export async function listSources(): Promise<RentalSourceRow[]> {
  return getOrm().select().from(t).orderBy(asc(t.createdAt));
}

export async function countSources(): Promise<number> {
  const [row] = await getOrm().select({ n: count() }).from(t);
  return row?.n ?? 0;
}

export async function findSource(id: string): Promise<RentalSourceRow | undefined> {
  const [row] = await getOrm().select().from(t).where(eq(t.id, id)).limit(1);
  return row;
}

export async function findByKey(key: string): Promise<RentalSourceRow | undefined> {
  const [row] = await getOrm().select().from(t).where(eq(t.websiteKey, key)).limit(1);
  return row;
}

export async function insertSource(values: Omit<NewRentalSourceRow, "id">): Promise<RentalSourceRow> {
  const [row] = await getOrm().insert(t).values({ id: newId(), ...values }).returning();
  return row!;
}

export async function updateSource(id: string, patch: Partial<Omit<NewRentalSourceRow, "id" | "createdAt">>): Promise<RentalSourceRow | undefined> {
  const [row] = await getOrm().update(t).set({ ...patch, updatedAt: new Date() }).where(eq(t.id, id)).returning();
  return row;
}

export async function deleteSource(id: string): Promise<void> {
  await getOrm().delete(t).where(eq(t.id, id));
}

/** Marks a read as started, unless one is running (and not timed out) or the last one began after `since`.
 *  Returns the attempt time, or null when another read has it. */
export async function claimRead(id: string, now: Date, since: Date, timedOut: Date): Promise<Date | null> {
  const [row] = await getOrm()
    .update(t)
    .set({ attemptAt: now, running: true })
    .where(and(
      eq(t.id, id),
      or(eq(t.running, false), lt(t.attemptAt, timedOut)),
      or(isNull(t.attemptAt), lt(t.attemptAt, since)),
    ))
    .returning({ attemptAt: t.attemptAt });
  return row?.attemptAt ?? null;
}

/** Saves a read's result, only if it is still the latest attempt (an edit or a newer read wins). */
export async function finishRead(id: string, attemptAt: Date, patch: Partial<NewRentalSourceRow>): Promise<void> {
  await getOrm().update(t).set({ ...patch, running: false }).where(and(eq(t.id, id), eq(t.attemptAt, attemptAt), eq(t.running, true)));
}
