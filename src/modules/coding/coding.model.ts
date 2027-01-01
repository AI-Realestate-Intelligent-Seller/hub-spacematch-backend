// Coding desk: one row per coding task an admin gives the AI (admin panel › Coding desk).
import { customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/** working: the AI is coding · checking: tests + preview are running · ready: waiting for Approve ·
 *  attention: needs a person (see `problem`) · deploying: approved, going live · live · rejected */
export const TASK_STATUSES = ["working", "checking", "ready", "attention", "deploying", "live", "rejected"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Merged in this order: the API first, so nothing goes live before the API it needs; then Kohda (it calls the API,
 *  and the website reaches it through the API); the website last. */
export const REPOS = ["backend", "kohda", "frontend"] as const;
export type Repo = (typeof REPOS)[number];
/** Repos with a Vercel test site: their branch always exists (an empty commit when unchanged), so the preview has both
 *  halves. Kohda runs on Render and has no preview: it gets a branch only when a task changes it, and only its
 *  automatic checks run before Approve. */
export const PREVIEWED: readonly Repo[] = ["backend", "frontend"];
export const hasPreview = (repo: RepoKey) => (PREVIEWED as readonly string[]).includes(repo);
/** A task in an admin's own GitHub repo has one repo, under this key (coding.repos.ts). */
export const OWN = "own";
export type RepoKey = Repo | typeof OWN;

/** Why a task needs a person; decides which button the desk offers. */
export const PROBLEMS = ["start", "budget", "stopped", "empty", "checks", "preview", "conflict", "deploy", "closed", "github", "merge"] as const;
export type Problem = (typeof PROBLEMS)[number];

export type ChangedFile = { path: string; status: "added" | "changed" | "deleted" };
export type Check = { state: "waiting" | "passed" | "failed"; note?: string; url?: string };
/** What the task did in one repo. `files` empty = nothing changed there (its branch only exists for the preview). */
export type RepoWork = {
  /** The commit on main the changes are based on. */
  base: string;
  /** The newest commit on the task's branch. */
  head: string;
  files: ChangedFile[];
  pull?: { number: number; url: string };
  checks?: Check;
  /** The Vercel preview of this repo's branch (none for Kohda). */
  preview?: Check;
  /** The commit on main after Approve, and its live deployment. */
  merged?: string;
  live?: Check;
};

export const codingTasks = pgTable(
  "coding_tasks",
  {
    id: text().primaryKey(),
    /** Shown as "#12"; the branch is desk/12. */
    number: integer().notNull().generatedAlwaysAsIdentity().unique(),
    title: text().notNull(),
    details: text().notNull(),
    /** Optional checklist from the admin: when is this finished? */
    doneWhen: text(),
    /** The plan the admin approved before the task started (plain text), if they asked for one. */
    plan: text(),
    /** Storage keys of attached screenshots. */
    shotKeys: jsonb().$type<string[]>().notNull().default([]),
    model: text().notNull(),
    status: text({ enum: TASK_STATUSES }).notNull().default("working"),
    problem: text({ enum: PROBLEMS }),
    /** Plain-language line about the current status (why it needs attention, what it's waiting for). */
    note: text(),
    /** The AI's session at Anthropic. Null when it never started or ended for good. */
    sessionId: text(),
    /** How many outcomes (the task, then each "ask for changes") this session was given. */
    sessionRounds: integer().notNull().default(0),
    /** The last output file handled, so one result is never published twice. */
    outputId: text(),
    budgetCents: integer().notNull(),
    /** Spend of the current session, and of sessions that ended before it. */
    costCents: integer().notNull().default(0),
    earlierCostCents: integer().notNull().default(0),
    /** What the AI says it did, for the admin (plain text). */
    summary: text(),
    repos: jsonb().$type<Partial<Record<RepoKey, RepoWork>>>().notNull().default({}),
    /** Null: the Hub (its three repos). Otherwise "owner/name": one repo of the admin who added it, reached with that
     *  admin's GitHub connection (coding.repos.ts); its default branch is targetBranch. */
    targetRepo: text(),
    targetBranch: text(),
    /** The admin whose GitHub connection a personal task uses. Only they see and steer the task. */
    ownerUserId: text(),
    /** Progress lines, newest last (the last 80). */
    log: jsonb().$type<{ at: string; text: string }[]>().notNull().default([]),
    lastEventAt: text(),
    /** Every "ask for changes", oldest first. */
    requests: jsonb().$type<{ at: string; by: string; text: string }[]>().notNull().default([]),
    createdBy: text().notNull(),
    approvedBy: text(),
    approvedAt: timestamp({ withTimezone: true }),
    /** When the AI last stopped or the last commit was pushed: how long we have been waiting. */
    waitingSince: timestamp({ withTimezone: true }),
    /** One sync or action at a time. */
    lockedUntil: timestamp({ withTimezone: true }),
    syncedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [index("coding_tasks_status_idx").on(t.status)],
).enableRLS();

export type CodingTask = typeof codingTasks.$inferSelect;

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/** The preview of a task's finished work (coding.drawn.ts): still pages drawn on the AI's machine, on a link that needs
 *  no sign-in and works for an hour. Deleted once the task is approved, rejected or changed. */
export const codingPreviews = pgTable("coding_previews", {
  taskId: text().primaryKey().references(() => codingTasks.id, { onDelete: "cascade" }),
  /** The HTML of page n is the file page-n.html. */
  pages: jsonb().$type<{ path: string; title: string }[]>().notNull(),
  /** In the link: long and random. */
  token: text().unique(),
  expiresAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

export const codingPreviewFiles = pgTable("coding_preview_files", {
  taskId: text().notNull().references(() => codingPreviews.taskId, { onDelete: "cascade" }),
  name: text().notNull(),
  type: text().notNull(),
  content: bytea().notNull(),
}, t => [primaryKey({ columns: [t.taskId, t.name] })]).enableRLS();
