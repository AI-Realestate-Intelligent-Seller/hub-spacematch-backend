// Jarvis, the Hub assistant: one row per conversation and one per message in it.
// `content` is the exact Claude API message (text, thinking, tool calls, tool results). It is replayed as-is on the
// next question, so rows are only ever appended, never edited.
// assistant_actions: every change Jarvis proposed (phase 2), whether the person confirmed it, and what happened.
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

export const assistantThreads = pgTable(
  "assistant_threads",
  {
    id: text().primaryKey(),
    userId: text().notNull().references(() => users.id, { onDelete: "cascade" }),
    title: text().notNull(),
    /** While actions wait for Confirm: the other lookup results of that same turn, sent along with the answers. */
    pendingResults: jsonb().$type<unknown[]>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [index("assistant_threads_user_idx").on(t.userId, t.updatedAt)],
).enableRLS();

export const assistantMessages = pgTable(
  "assistant_messages",
  {
    /** Order within the thread. */
    seq: integer().primaryKey().generatedAlwaysAsIdentity(),
    threadId: text().notNull().references(() => assistantThreads.id, { onDelete: "cascade" }),
    role: text({ enum: ["user", "assistant"] }).notNull(),
    /** Claude API content blocks. */
    content: jsonb().$type<unknown[]>().notNull(),
    /** True for the question the person typed (not tool results). Used for the daily limit and the history list. */
    asked: integer().notNull().default(0),
    /** Token usage of an assistant reply: input, output, cache reads/writes. */
    usage: jsonb().$type<Record<string, number>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [index("assistant_messages_thread_idx").on(t.threadId, t.seq)],
).enableRLS();

export const ACTION_STATUSES = ["pending", "running", "done", "failed", "cancelled", "expired"] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const assistantActions = pgTable(
  "assistant_actions",
  {
    id: text().primaryKey(),
    /** Kept (as null) when the person deletes the chat, so the log outlives it. */
    threadId: text().references(() => assistantThreads.id, { onDelete: "set null" }),
    userId: text().notNull().references(() => users.id, { onDelete: "cascade" }),
    /** The tool_use block this answers. */
    toolUseId: text().notNull(),
    tool: text().notNull(),
    input: jsonb().$type<Record<string, unknown>>().notNull(),
    /** What the person was shown to confirm. */
    summary: text().notNull(),
    status: text({ enum: ACTION_STATUSES }).notNull().default("pending"),
    /** What the Hub answered (trimmed), or why it failed. */
    result: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp({ withTimezone: true }),
  },
  t => [index("assistant_actions_thread_idx").on(t.threadId, t.status), index("assistant_actions_created_idx").on(t.createdAt)],
).enableRLS();

export type AssistantActionRow = typeof assistantActions.$inferSelect;
export type AssistantThreadRow = typeof assistantThreads.$inferSelect;
export type AssistantMessageRow = typeof assistantMessages.$inferSelect;
