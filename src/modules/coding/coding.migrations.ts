// A Coding desk task's database change, handled by Approve so admins never run migrations themselves:
//   Approve  → the task branch's migrations the live database hasn't run are applied (one transaction, recorded in
//              drizzle.__drizzle_migrations exactly like Drizzle's migrator), then the code is merged. If nothing could
//              be merged, the change is undone again, so the live database is left as it was.
//   Reject   → the change the preview build put on the test database is undone, so a later task can add it again.
// Only additions run this way, as `npm run db:generate` writes them: new tables, columns, indexes, constraints, enum
// types, row security, and filling in what's new (no IF NOT EXISTS: it may have done nothing, so it can't be undone).
// Each has an exact undo, and the live site's current code keeps working while the new code deploys. Anything that
// changes or removes what exists is refused here: a developer has to look at it.
import { createHash } from "node:crypto";
import postgres from "postgres";
import { config } from "../../config/index.js";
import { getDb } from "../../db/client.js";
import { badRequest, conflict, HttpError, serviceUnavailable } from "../../utils/http-error.js";
import { code } from "../admin-db/sql-guard.js";
import { logger } from "../../utils/logger.js";
import * as github from "./coding.github.js";
import type { CodingTask } from "./coding.model.js";

const FOLDER = "src/db/migrations";
const FILE = /^src\/db\/migrations\/[^/]+\.sql$/;

export type Migration = { name: string; when: number; sql: string };
export type Target = "live" | "test";
export type MigrationDeps = {
  readFile: (path: string, ref: string) => Promise<string | null>;
  /** The newest created_at in the live drizzle.__drizzle_migrations (0 when none). */
  lastApplied: () => Promise<number>;
  /** Runs the migrations in one transaction and records them (live database). */
  apply: (list: Migration[]) => Promise<void>;
  /** Undoes the migrations that are recorded there, newest first, in one transaction; returns how many. */
  undo: (target: Target, list: Migration[]) => Promise<number>;
};

export const hashOf = (m: Migration) => createHash("sha256").update(m.sql).digest("hex");
const statements = (sql: string) =>
  sql.split("--> statement-breakpoint").map(s => s.replace(/^\s*--.*$/gm, "").trim().replace(/;\s*$/, "")).filter(Boolean);

// ---- What may run without a developer, and how to undo it ----------------------------------------------------

const ID = String.raw`(?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))?`;
const bare = (id: string) => id.split(".").pop()!.replace(/^"|"$/g, "");
const quote = (id: string) => id.split(".").map(p => (p.startsWith('"') ? p : `"${p}"`)).join(".");
const re = (pattern: string) => new RegExp(pattern, "is");

/** `s` cut at its commas that are outside brackets, strings, names and comments. */
function topLevel(s: string): string[] {
  const c = code(s);
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < c.length; i++) {
    if (c[i] === "(") depth++;
    else if (c[i] === ")") depth--;
    else if (c[i] === "," && depth === 0) (parts.push(s.slice(from, i)), (from = i + 1));
  }
  parts.push(s.slice(from));
  return parts.map(p => p.trim());
}

/** The statements that undo `m`, in the order to run them (newest first). Refuses anything that isn't an addition. */
export function undoOf(m: Migration): string[] {
  const tables = new Set<string>();
  const columns = new Set<string>();
  const undo: string[] = [];
  const refuse = (s: string): never => {
    throw badRequest(`This task's database change (${m.name}) changes or removes something that's already there: "${s.replace(/\s+/g, " ").slice(0, 80)}". Approve can only put changes that add things live. Ask the Coding desk for changes so it only adds, or have a developer put it live.`);
  };
  const one = (s: string) => {
    const blanked = code(s).trim();
    const semi = blanked.indexOf(";");
    if (semi >= 0 && blanked.slice(semi + 1).trim()) refuse(s); // a second statement riding along
    s = s.trim().replace(/;$/, "").trim();
    // One action per ALTER TABLE: "ADD COLUMN a int, DROP COLUMN b" must not pass as an addition.
    if (/^ALTER\b/i.test(s) && topLevel(s).length > 1) refuse(s);
    let x: RegExpExecArray | null;
    if ((x = re(`^CREATE TABLE (${ID})\\s*\\(`).exec(s))) {
      tables.add(bare(x[1]!));
      undo.push(`DROP TABLE IF EXISTS ${quote(x[1]!)}`);
    } else if ((x = re(`^CREATE (?:UNIQUE )?INDEX (?!IF )(${ID}) ON (?:ONLY )?(${ID})`).exec(s))) {
      if (!tables.has(bare(x[2]!))) undo.push(`DROP INDEX IF EXISTS ${quote(x[1]!)}`);
    } else if ((x = re(`^ALTER TABLE (?:ONLY )?(${ID}) ADD COLUMN (?!IF )(${ID})`).exec(s))) {
      columns.add(`${bare(x[1]!)}.${bare(x[2]!)}`);
      if (!tables.has(bare(x[1]!))) undo.push(`ALTER TABLE ${quote(x[1]!)} DROP COLUMN IF EXISTS ${quote(x[2]!)}`);
    } else if ((x = re(`^ALTER TABLE (?:ONLY )?(${ID}) ADD CONSTRAINT (${ID}) `).exec(s))) {
      if (!tables.has(bare(x[1]!))) undo.push(`ALTER TABLE ${quote(x[1]!)} DROP CONSTRAINT IF EXISTS ${quote(x[2]!)}`);
    } else if ((x = re(`^ALTER TABLE (?:ONLY )?(${ID}) ENABLE ROW LEVEL SECURITY$`).exec(s))) {
      // Nothing to undo: on a new table it goes with the table, and every existing table already has it on.
    } else if ((x = re(`^CREATE TYPE (${ID}) AS ENUM\\s*\\(`).exec(s))) {
      undo.push(`DROP TYPE IF EXISTS ${quote(x[1]!)}`);
    } else if ((x = re(`^INSERT INTO (${ID})`).exec(s))) {
      if (!tables.has(bare(x[1]!))) refuse(s); // rows go away with their new table
    } else if ((x = re(`^UPDATE (?:ONLY )?(${ID}) SET `).exec(s))) {
      // Filling in a column this change adds (it goes away with the column), never changing existing columns.
      const table = bare(x[1]!);
      const rest = s.slice(x[0].length);
      const where = code(rest).search(/\s(WHERE|FROM|RETURNING)\s/i);
      const set = topLevel(where < 0 ? rest : rest.slice(0, where)).map(a => re(`^(${ID})\\s*=`).exec(a)?.[1]);
      const ok = set.length > 0 && set.every(c => c && columns.has(`${table}.${bare(c)}`));
      if (!tables.has(table) && !ok) refuse(s);
    } else {
      refuse(s);
    }
  };
  for (const s of statements(m.sql)) one(s);
  return undo.reverse();
}

// ---- The databases ------------------------------------------------------------------------------------------

function urlOf(target: Target) {
  const url = target === "live" ? config.database.directUrl : config.coding.testDatabaseUrl;
  if (!url) throw serviceUnavailable(target === "live" ? "DIRECT_DATABASE_URL is empty: the live database can't be updated." : "The test database isn't set (PREVIEW_DATABASE_URL).");
  return url;
}

async function inTransaction(target: Target, work: (t: postgres.TransactionSql) => Promise<unknown>) {
  const sql = postgres(urlOf(target), { max: 1, ssl: "require", prepare: false, onnotice: () => {} });
  try {
    await sql.begin(work);
  } finally {
    await sql.end();
  }
}

export const live: MigrationDeps = {
  readFile: (path, ref) => github.readFile("backend", path, ref),
  async lastApplied() {
    const [row] = await getDb()<{ n: string }[]>`select coalesce(max(created_at), 0)::text as n from drizzle.__drizzle_migrations`;
    return Number(row?.n ?? 0);
  },
  apply: list => inTransaction("live", async t => {
    for (const m of list) {
      for (const s of m.sql.split("--> statement-breakpoint")) if (s.trim()) await t.unsafe(s);
      await t`insert into drizzle.__drizzle_migrations ("hash", "created_at") values (${hashOf(m)}, ${m.when})`;
    }
  }),
  async undo(target, list) {
    let undone = 0;
    await inTransaction(target, async t => {
      for (const m of [...list].reverse()) {
        const gone = await t`delete from drizzle.__drizzle_migrations where hash = ${hashOf(m)} returning id`;
        if (!gone.length) continue; // never ran there
        for (const s of undoOf(m)) await t.unsafe(s);
        undone++;
      }
    });
    return undone;
  },
};

// ---- What the Coding desk calls -----------------------------------------------------------------------------

async function journalOf(t: CodingTask, deps: MigrationDeps) {
  const head = t.repos.backend?.head;
  const journal = head ? await deps.readFile(`${FOLDER}/meta/_journal.json`, head) : null;
  if (!head || !journal) return null;
  const entries = (JSON.parse(journal) as { entries: { tag: string; when: number }[] }).entries;
  // A migration file the task adds but never listed in the journal would be skipped by every migrator: the task
  // would look like it needs nothing while the live database lacks its tables. Refuse it instead.
  const listed = new Set(entries.map(e => `${FOLDER}/${e.tag}.sql`));
  const unlisted = (t.repos.backend?.files ?? []).filter(f => f.status !== "deleted" && FILE.test(f.path) && !listed.has(f.path));
  if (unlisted.length) {
    throw conflict(`The task adds ${unlisted.map(f => f.path.split("/").pop()).join(", ")} without listing it in the migration journal (made by hand, not with db:generate). Ask the Coding desk for changes: generate the migration with npm run db:generate.`);
  }
  const read = (e: { tag: string; when: number }) => deps.readFile(`${FOLDER}/${e.tag}.sql`, head).then(sql => {
    if (sql === null) throw conflict(`The task's migration ${e.tag} is missing from its branch.`);
    return { name: e.tag, when: e.when, sql };
  });
  return { entries: [...entries].sort((a, b) => a.when - b.when), read };
}

/** The task branch's migrations the live database hasn't run (oldest first). */
export async function pendingMigrations(t: CodingTask, deps: MigrationDeps = live): Promise<Migration[]> {
  const j = await journalOf(t, deps);
  if (!j) return [];
  const last = await deps.lastApplied();
  return Promise.all(j.entries.filter(e => e.when > last).map(j.read));
}

/** Approve, step 1: puts the pending migrations on the live database. Checked first: additions only. */
export async function updateLiveDatabase(t: CodingTask, deps: MigrationDeps = live): Promise<Migration[]> {
  const pending = await pendingMigrations(t, deps);
  pending.forEach(undoOf);
  if (pending.length) {
    await deps.apply(pending).catch(e => {
      throw new HttpError(502, "database_failed", `The live database refused the change, so nothing was approved: ${String((e as Error)?.message ?? e).slice(0, 300)}`);
    });
    logger.info("coding desk: live database updated", { migrations: pending.map(m => m.name) });
  }
  return pending;
}

/** Approve couldn't merge anything: the live database goes back to how it was. */
export const undoLiveDatabase = (list: Migration[], deps: MigrationDeps = live) => deps.undo("live", list);

/** Reject: undoes what the task's own migrations put on the test database (when it's set). Returns how many. */
export async function undoTestDatabase(t: CodingTask, deps: MigrationDeps = live): Promise<number> {
  if (!config.coding.testDatabaseUrl && deps === live) return 0;
  const added = new Set((t.repos.backend?.files ?? []).filter(f => f.status === "added" && FILE.test(f.path)).map(f => f.path));
  if (!added.size) return 0;
  const j = await journalOf(t, deps);
  if (!j) return 0;
  return deps.undo("test", await Promise.all(j.entries.filter(e => added.has(`${FOLDER}/${e.tag}.sql`)).map(j.read)));
}
