// A Coding desk task's database change, put on the live database before Approve (from the task, or by Kohda behind a
// Confirm card), instead of an admin running it by hand. It does what `npm run db:migrate:run` does with the task
// branch's migrations: runs the files the live database hasn't run yet, in one transaction on DIRECT_DATABASE_URL,
// and records each in drizzle.__drizzle_migrations (hash = sha256 of the file, created_at = its journal time), so the
// deploy's migrator then sees them as done.
import { createHash } from "node:crypto";
import postgres from "postgres";
import { config } from "../../config/index.js";
import { getDb } from "../../db/client.js";
import { conflict, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import * as github from "./coding.github.js";
import type { CodingTask } from "./coding.model.js";

const FOLDER = "src/db/migrations";

export type Migration = { name: string; when: number; sql: string };
export type MigrationDeps = {
  readFile: (path: string, ref: string) => Promise<string | null>;
  /** The newest created_at in drizzle.__drizzle_migrations (0 when none). */
  lastApplied: () => Promise<number>;
  apply: (list: { sql: string; hash: string; when: number }[]) => Promise<void>;
};

const live: MigrationDeps = {
  readFile: (path, ref) => github.readFile("backend", path, ref),
  async lastApplied() {
    const [row] = await getDb()<{ n: string }[]>`select coalesce(max(created_at), 0)::text as n from drizzle.__drizzle_migrations`;
    return Number(row?.n ?? 0);
  },
  async apply(list) {
    if (!config.database.directUrl) throw serviceUnavailable("DIRECT_DATABASE_URL is empty: migrations need the direct connection.");
    const sql = postgres(config.database.directUrl, { max: 1, ssl: "require", onnotice: () => {} });
    try {
      await sql.begin(async t => {
        for (const m of list) {
          for (const statement of m.sql.split("--> statement-breakpoint")) if (statement.trim()) await t.unsafe(statement);
          await t`insert into drizzle.__drizzle_migrations ("hash", "created_at") values (${m.hash}, ${m.when})`;
        }
      });
    } finally {
      await sql.end();
    }
  },
};

/** The task branch's migrations the live database hasn't run (oldest first). */
export async function pendingMigrations(t: CodingTask, deps: MigrationDeps = live): Promise<Migration[]> {
  const head = t.repos.backend?.head;
  if (!head) return [];
  const journal = await deps.readFile(`${FOLDER}/meta/_journal.json`, head);
  if (!journal) return [];
  const entries = (JSON.parse(journal) as { entries: { tag: string; when: number }[] }).entries;
  // A migration file the task adds but never listed in the journal would be skipped by every migrator: the task
  // would look like it needs nothing while the live database lacks its tables. Refuse it instead.
  const listed = new Set(entries.map(e => `${FOLDER}/${e.tag}.sql`));
  const unlisted = (t.repos.backend?.files ?? []).filter(f => f.status !== "deleted" && /^src\/db\/migrations\/[^/]+\.sql$/.test(f.path) && !listed.has(f.path));
  if (unlisted.length) {
    throw conflict(`The task adds ${unlisted.map(f => f.path.split("/").pop()).join(", ")} without listing it in the migration journal (made by hand, not with db:generate). Ask the Coding desk for changes: generate the migration with npm run db:generate.`);
  }
  const last = await deps.lastApplied();
  return Promise.all(entries.filter(e => e.when > last).sort((a, b) => a.when - b.when).map(async e => {
    const sql = await deps.readFile(`${FOLDER}/${e.tag}.sql`, head);
    if (sql === null) throw conflict(`The task's migration ${e.tag} is missing from its branch.`);
    return { name: e.tag, when: e.when, sql };
  }));
}

/** Runs the pending migrations, only when the task is ready and they are exactly `files` (what the admin saw). */
export async function applyMigrations(t: CodingTask, files: string[], deps: MigrationDeps = live) {
  if (t.status !== "ready") throw conflict("Only a task that's ready to approve can update the live database.");
  const pending = await pendingMigrations(t, deps);
  if (pending.map(p => p.name).join("\n") !== files.join("\n")) {
    throw conflict("The task's database change has changed since you looked at it. Check it again.");
  }
  if (!pending.length) return { applied: [] as string[] };
  await deps.apply(pending.map(m => ({ sql: m.sql, hash: createHash("sha256").update(m.sql).digest("hex"), when: m.when })));
  logger.info("coding desk: live database updated", { migrations: files });
  return { applied: pending.map(p => p.name) };
}
