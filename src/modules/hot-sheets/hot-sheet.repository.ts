// All database queries for the hot sheet. Only hot-sheet.service.ts calls this file.
import { desc, lt, lte } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { type HotSheet, hotSheets } from "./hot-sheet.model.js";

/** The newest sheet up to `day`: today's, or the last one that worked. */
export async function latest(day: string): Promise<HotSheet | undefined> {
  return (await getOrm().select().from(hotSheets).where(lte(hotSheets.day, day)).orderBy(desc(hotSheets.day)).limit(1))[0];
}

export async function save(sheet: Omit<HotSheet, "pulledAt">, keepFrom: string): Promise<void> {
  const { day, ...set } = { ...sheet, pulledAt: new Date() };
  await getOrm().insert(hotSheets).values({ day, ...set }).onConflictDoUpdate({ target: hotSheets.day, set });
  await getOrm().delete(hotSheets).where(lt(hotSheets.day, keepFrom));
}
