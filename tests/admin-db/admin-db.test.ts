// npm run test:admin-db — Kohda's database tool for admins, without a database: the one-statement check, what each
// route accepts, the 200-row cap, preview always undone, and execute only with the row count shown on Confirm.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { execute, preview, query, type Runner } from "../../src/modules/admin-db/admin-db.service.js";
import { statementKind } from "../../src/modules/admin-db/sql-guard.js";

test("one statement at a time, whatever hides a semicolon", () => {
  assert.equal(statementKind("select ';' as a"), "read");
  assert.equal(statementKind("select 'it''s; fine'"), "read");
  assert.equal(statementKind("select E'a\\';b'"), "read");
  assert.equal(statementKind('select 1 as "x;y"'), "read");
  assert.equal(statementKind("select 1 -- ; drop table x\n"), "read");
  assert.equal(statementKind("select /* ; /* nested ; */ */ 1"), "read");
  assert.equal(statementKind("select $$a;b$$, $q$c;d$q$"), "read");
  assert.equal(statementKind("  select 1;  -- done\n"), "read");
  assert.throws(() => statementKind("select 1; delete from listings"), /one statement/i);
  assert.throws(() => statementKind("COMMIT; delete from listings"), /one statement/i);
  assert.throws(() => statementKind("select 'a'; select 'b'"), /one statement/i);
  assert.throws(() => statementKind("   "), /empty/i);
});

test("reads and writes are told apart by the first word; anything else is refused", () => {
  assert.equal(statementKind("WITH a AS (select 1) select * from a"), "read");
  assert.equal(statementKind("explain select 1"), "read");
  assert.equal(statementKind("update listings set status = 'live' where id = '1'"), "write");
  assert.equal(statementKind("/* why */ DELETE from listings where id = '1'"), "write");
  assert.equal(statementKind("insert into vendors (id) values ('v')"), "write");
  // A data-changing WITH counts as a read: the write routes refuse it, the read route runs it read-only.
  assert.equal(statementKind("with d as (delete from listings returning *) select 1"), "read");
  for (const bad of ["drop table listings", "truncate listings", "alter table x add column y int", "grant all on x to y",
    "set role postgres", "reset role", "copy listings to stdout", "do $$ begin end $$", "commit", "vacuum"]) {
    assert.throws(() => statementKind(bad), /can't run/i, bad);
  }
});

type Call = { sql: string; limit?: number };
function fake(result: { rows?: Record<string, unknown>[]; count: number }) {
  const calls: Call[] = [];
  const seen: { readOnly?: boolean; committed?: boolean } = {};
  const runner: Runner = async (work, opts) => {
    seen.readOnly = opts.readOnly;
    const out = await work({ run: async (sql, limit) => (calls.push({ sql, limit }), { rows: result.rows ?? [], count: result.count }) });
    seen.committed = out.commit;
    return out.value;
  };
  return { runner, calls, seen };
}

test("query runs read-only and caps the rows", async () => {
  const rows = Array.from({ length: 201 }, (_, i) => ({ i }));
  const f = fake({ rows, count: 201 });
  const r = await query("select * from listings", f.runner);
  assert.equal(r.rows.length, 200);
  assert.equal(r.truncated, true);
  assert.deepEqual(f.seen, { readOnly: true, committed: false });
  assert.equal(f.calls[0]!.limit, 201);
  await assert.rejects(query("delete from listings", f.runner), /only reads the database/i);
});

test("preview reports the rows and is always undone", async () => {
  const f = fake({ rows: Array.from({ length: 25 }, (_, i) => ({ id: i })), count: 3 });
  const r = await preview("update listings set status = 'live' where agent_email = 'a@b.c' returning id", f.runner);
  assert.equal(r.rows, 3);
  assert.equal(r.sample.length, 20);
  assert.deepEqual(f.seen, { readOnly: false, committed: false });
  await assert.rejects(preview("select 1", f.runner), /insert, update or delete/i);
  await assert.rejects(preview("with d as (delete from listings returning *) select 1", f.runner), /insert, update or delete/i);
});

test("execute commits only the row count shown on the Confirm card", async () => {
  const admin = { email: "admin@example.org" };
  const wrong = fake({ count: 3 });
  await assert.rejects(execute("delete from vendors where city = 'X'", 2, admin, wrong.runner), err => {
    assert.match(String(err), /3 rows.*2/);
    return true;
  });
  assert.equal(wrong.seen.committed, false);
  const right = fake({ count: 3 });
  assert.deepEqual(await execute("delete from vendors where city = 'X'", 3, admin, right.runner), { rows: 3 });
  assert.equal(right.seen.committed, true);
});

test("every secret column in the migrations is closed to kohda_admin", () => {
  const dir = new URL("../../src/db/migrations/", import.meta.url);
  const files = readdirSync(dir).filter(f => f.endsWith(".sql")).sort().map(f => readFileSync(new URL(f, dir), "utf8"));
  const closed = files.filter(s => s.includes("FROM kohda_admin")).join("\n");
  const isSecret = (c: string) => /(^|_)(token|token_hash|secret|password|p256dh)$|^signin_key$/.test(c);
  const open = new Set<string>();
  for (const sql of files) {
    const dropped = [...sql.matchAll(/DROP TABLE (?:IF EXISTS )?"(\w+)"/g)].map(m => m[1]!);
    for (const [, table, body] of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?"(\w+)" \(([\s\S]*?)\n\)/g)) {
      for (const [, col] of body!.matchAll(/^\s*"(\w+)"/gm)) if (isSecret(col!)) open.add(table!);
    }
    for (const [, table, col] of sql.matchAll(/ALTER TABLE "(\w+)" ADD COLUMN "(\w+)"/g)) if (isSecret(col!)) open.add(table!);
    for (const t of dropped) open.delete(t);
  }
  assert.ok(open.has("doc_shares") && open.has("open_houses"));
  const missing = [...open].filter(t => !new RegExp(`\\b${t}\\b`).test(closed));
  assert.deepEqual(missing, [], "Revoke these from kohda_admin in the migration that adds them (see 0061).");
});
