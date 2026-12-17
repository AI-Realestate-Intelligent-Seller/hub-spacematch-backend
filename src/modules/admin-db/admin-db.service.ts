// Kohda's database tool for admins: read any business table, and change rows only with the count the admin saw.
// Runs as kohda_admin (ADMIN_DB_URL, migration 0047), never the owner: no secret tables, no share-link tokens, no
// creating, altering, dropping or emptying tables. Every transaction has a 15 s statement timeout.
//   query    one read, READ ONLY transaction, up to MAX_ROWS rows
//   preview  one INSERT / UPDATE / DELETE, always rolled back: how many rows, and a sample if it has RETURNING
//   execute  the same, committed only when the count equals expectedRows (what the Confirm card showed)
import postgres from "postgres";
import { config } from "../../config/index.js";
import { badRequest, HttpError } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { statementKind } from "./sql-guard.js";

export const MAX_ROWS = 200;
const SAMPLE = 20;

type Row = Record<string, unknown>;
export type Tx = { run(sql: string, limit?: number): Promise<{ rows: Row[]; count: number }> };
/** Runs `work` in one transaction; it commits only when work says so (otherwise it is rolled back). */
export type Runner = <T>(work: (tx: Tx) => Promise<{ value: T; commit: boolean }>, opts: { readOnly: boolean }) => Promise<T>;

let client: postgres.Sql | undefined;
function db(): postgres.Sql {
  if (!config.adminDb.url) throw new HttpError(503, "admin_db_off", "Kohda's database tool isn't set up (ADMIN_DB_URL is empty).");
  client ??= postgres(config.adminDb.url, { prepare: false, ssl: "require", max: 2, onnotice: () => {} });
  return client;
}

class Undo {
  constructor(readonly value: unknown) {}
}

export const dbRunner: Runner = async (work, { readOnly }) => {
  try {
    return (await db().begin(async t => {
      if (readOnly) await t.unsafe("set transaction read only");
      await t.unsafe("set local statement_timeout = '15s'");
      const out = await work({
        async run(text, limit) {
          if (!limit) {
            const r = await t.unsafe(text);
            return { rows: [...r], count: r.count };
          }
          for await (const rows of t.unsafe(text).cursor(limit)) return { rows: [...rows], count: rows.length };
          return { rows: [], count: 0 };
        },
      });
      if (!out.commit) throw new Undo(out.value);
      return out.value;
    })) as never;
  } catch (e) {
    if (e instanceof Undo) return e.value as never;
    if (e instanceof postgres.PostgresError) throw badRequest(`The database refused: ${e.message}`);
    throw e;
  }
};

const rows = (n: number) => `${n} row${n === 1 ? "" : "s"}`;

export async function query(sql: string, runner: Runner = dbRunner) {
  if (statementKind(sql) !== "read") throw badRequest("query only reads the database: use preview, then execute, for changes.");
  return runner(async tx => {
    const r = await tx.run(sql, MAX_ROWS + 1);
    return { value: { rows: r.rows.slice(0, MAX_ROWS), truncated: r.rows.length > MAX_ROWS }, commit: false };
  }, { readOnly: true });
}

function change(sql: string) {
  if (statementKind(sql) !== "write") throw badRequest("Preview and execute take one INSERT, UPDATE or DELETE (no WITH).");
}

export async function preview(sql: string, runner: Runner = dbRunner) {
  change(sql);
  return runner(async tx => {
    const r = await tx.run(sql);
    return { value: { rows: r.count, sample: r.rows.slice(0, SAMPLE) }, commit: false };
  }, { readOnly: false });
}

export async function execute(sql: string, expectedRows: number, actor: { email: string }, runner: Runner = dbRunner) {
  change(sql);
  const done = await runner(async tx => {
    const r = await tx.run(sql);
    return { value: r.count, commit: r.count === expectedRows };
  }, { readOnly: false });
  if (done !== expectedRows) {
    throw new HttpError(409, "rows_changed", `This would change ${rows(done)}, not the ${expectedRows} shown on the Confirm card. Nothing was changed: preview it again.`);
  }
  logger.info("admin-db: executed", { by: actor.email, rows: done, sql: sql.slice(0, 2000) });
  return { rows: done };
}

/** The tables and columns Kohda may use (information_schema shows only what kohda_admin is granted). */
export async function tables(runner: Runner = dbRunner) {
  return runner(async tx => {
    const r = await tx.run(`select table_name, column_name, data_type, is_nullable from information_schema.columns
      where table_schema = 'public' order by table_name, ordinal_position`);
    const out = new Map<string, { name: string; type: string; nullable: boolean }[]>();
    for (const c of r.rows) {
      const list = out.get(String(c.table_name)) ?? [];
      list.push({ name: String(c.column_name), type: String(c.data_type), nullable: c.is_nullable === "YES" });
      out.set(String(c.table_name), list);
    }
    return { value: { tables: [...out].map(([name, columns]) => ({ name, columns })) }, commit: false };
  }, { readOnly: true });
}
