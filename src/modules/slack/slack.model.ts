// Coding desk requests made in Slack: one row per Slack thread. The thread is where the plan, the questions and
// the task's news go; replies in it steer the request (see slack.flow.ts).
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/** planning: the AI is writing the plan · ready: plan posted, waiting for "Build it" · failed: planning failed
 *  (a reply plans again) · started: a Coding desk task exists (taskId) · cancelled */
export const SLACK_STATES = ["planning", "ready", "failed", "started", "cancelled"] as const;
export type SlackState = (typeof SLACK_STATES)[number];

export const slackThreads = pgTable(
  "slack_threads",
  {
    id: text().primaryKey(),
    channel: text().notNull(),
    /** The thread's first message (Slack's ts). */
    threadTs: text().notNull(),
    /** The Hub admin who asked (email) and their Slack user id. */
    requestedBy: text().notNull(),
    slackUser: text().notNull(),
    title: text().notNull(),
    details: text().notNull(),
    doneWhen: text(),
    shotKeys: jsonb().$type<string[]>().notNull().default([]),
    state: text({ enum: SLACK_STATES }).notNull().default("planning"),
    /** The planning session and the plan file it writes (coding.plan.ts). */
    sessionId: text(),
    planFile: text(),
    plan: text(),
    error: text(),
    taskId: text(),
    /** The bot's "working on it" message (updated with progress) and the plan message (its buttons). */
    statusTs: text(),
    planTs: text(),
    /** The last task news posted ("status/problem"), so each change is posted once. */
    lastNews: text(),
    lockedUntil: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [uniqueIndex("slack_threads_thread_idx").on(t.channel, t.threadTs), index("slack_threads_state_idx").on(t.state), index("slack_threads_task_idx").on(t.taskId)],
).enableRLS();

export type SlackThread = typeof slackThreads.$inferSelect;
