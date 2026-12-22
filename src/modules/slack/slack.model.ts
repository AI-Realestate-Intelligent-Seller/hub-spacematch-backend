// Slack threads the bot is in: one row per thread. Either a Coding desk request (the plan, questions and the task's
// news go there; replies steer it, slack.flow.ts) or a conversation with Kohda, the Hub assistant (slack.chat.ts).
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/** Workspaces connected with "Add to Slack" (slack.workspaces.ts): one row each. The bot token is sealed
 *  (secret-box, AES-256-GCM); it never leaves the backend. */
export const slackWorkspaces = pgTable("slack_workspaces", {
  teamId: text().primaryKey(),
  teamName: text().notNull(),
  botToken: text().notNull(),
  botUserId: text(),
  scopes: text().notNull().default(""),
  /** The Hub admin who connected it (email). */
  installedBy: text().notNull(),
  /** How many Hub people got the welcome DM. */
  welcomed: text(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}).enableRLS();
export type SlackWorkspace = typeof slackWorkspaces.$inferSelect;

/** planning: the AI is writing the plan · ready: plan posted, waiting for "Build it" · failed: planning failed
 *  (a reply plans again) · repo: waiting for the admin to pick which repo the request is for · started: a Coding desk task exists (taskId) · cancelled · chat: a Kohda conversation */
export const SLACK_STATES = ["repo", "planning", "ready", "failed", "started", "cancelled", "chat"] as const;
export type SlackState = (typeof SLACK_STATES)[number];

export const slackThreads = pgTable(
  "slack_threads",
  {
    id: text().primaryKey(),
    /** The Slack workspace (null: the one connected by hand, SLACK_BOT_TOKEN). */
    teamId: text(),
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
    /** The admin's own GitHub repo ("owner/name") the request is for; null = the Hub. */
    repo: text(),
    state: text({ enum: SLACK_STATES }).notNull().default("planning"),
    /** The planning session and the plan file it writes (coding.plan.ts). */
    sessionId: text(),
    planFile: text(),
    plan: text(),
    error: text(),
    taskId: text(),
    /** chat threads: Kohda's chat id (its history lives in Kohda). */
    kohdaThreadId: text(),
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
