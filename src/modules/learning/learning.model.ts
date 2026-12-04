// Learn section progress (was Convex hubSettings `training:<userId>` and the growthProgress table):
// one row per person and program. Academy: modules done, certification checks, staff sign-offs.
// 90-day plan: checklist items done and the level they're on.
import { jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export type AcademyData = {
  done: string[];
  quiz: Record<string, { best: number; total: number; at: string; tries: number }>;
  certs: Record<string, { by: string; at: string }>;
};
export type GrowthData = { done: string[]; level: number };

export const learningProgress = pgTable("learning_progress", {
  email: text().notNull(), // lower-case
  program: text().$type<"academy" | "growth">().notNull(),
  name: text().notNull(),
  data: jsonb().$type<AcademyData | GrowthData>().notNull(),
  startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.email, t.program] })]).enableRLS();

export type LearningRow = typeof learningProgress.$inferSelect;
