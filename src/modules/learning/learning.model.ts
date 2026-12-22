// Learn section progress (was Convex hubSettings `training:<userId>` and the growthProgress table):
// one row per person and program. Academy: modules done, certification checks, staff sign-offs.
// 90-day plan: checklist items done and the level they're on.
import { jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export type AcademyData = {
  done: string[];
  quiz: Record<string, { best: number; total: number; at: string; tries: number }>;
  certs: Record<string, { by: string; at: string }>;
};
/** Staff checked a task for the agent in Help mode ("Done by Cris"). */
export type GrowthHelpMark = { id: string; by: string; byName: string; at: number };
/** "Help me with this" on a task, or "week-N" for a whole week (from the Monday email). */
export type GrowthHelpRequest = {
  id: string;
  itemId: string;
  itemText: string;
  status: "open" | "done";
  createdAt: number;
  doneAt?: number;
  doneBy?: string;
  doneByName?: string;
};
// helped/help were added with the 2026-11-26 plan upgrade (no migration: older rows simply lack them).
export type GrowthData = { done: string[]; level: number; helped?: GrowthHelpMark[]; help?: GrowthHelpRequest[] };

export const learningProgress = pgTable("learning_progress", {
  email: text().notNull(), // lower-case
  program: text().$type<"academy" | "growth">().notNull(),
  name: text().notNull(),
  data: jsonb().$type<AcademyData | GrowthData>().notNull(),
  startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.email, t.program] })]).enableRLS();

export type LearningRow = typeof learningProgress.$inferSelect;
