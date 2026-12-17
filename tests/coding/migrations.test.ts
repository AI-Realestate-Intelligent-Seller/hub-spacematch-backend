// npm run test:coding — a Coding desk task's database change, applied from the chat: only migrations the live database
// hasn't run, recorded the way Drizzle's migrator records them, and only what the admin saw.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { applyMigrations, type MigrationDeps, pendingMigrations } from "../../src/modules/coding/coding.migrations.js";
import type { CodingTask } from "../../src/modules/coding/coding.model.js";

const journal = JSON.stringify({ entries: [
  { idx: 46, when: 100, tag: "0046_old" }, { idx: 47, when: 200, tag: "0047_new" }, { idx: 48, when: 300, tag: "0048_newer" },
] });
const files: Record<string, string> = {
  "src/db/migrations/meta/_journal.json": journal,
  "src/db/migrations/0047_new.sql": "CREATE TABLE a (id text);--> statement-breakpoint\nCREATE INDEX a_i ON a (id);",
  "src/db/migrations/0048_newer.sql": "ALTER TABLE a ADD COLUMN b int;",
};

function deps(last = 100) {
  const applied: { sql: string; hash: string; when: number }[][] = [];
  const reads: string[] = [];
  const d: MigrationDeps = {
    readFile: async (path, ref) => (reads.push(`${ref}:${path}`), files[path] ?? null),
    lastApplied: async () => last,
    apply: async list => void applied.push(list),
  };
  return { d, applied, reads };
}
const task = (status: CodingTask["status"] = "ready") =>
  ({ status, repos: { backend: { base: "b", head: "h1", files: [{ path: "src/db/migrations/0047_new.sql", status: "added" }] } } }) as unknown as CodingTask;

test("only migrations newer than the live database's last one are pending, read at the task's head", async () => {
  const { d, reads } = deps(100);
  const pending = await pendingMigrations(task(), d);
  assert.deepEqual(pending.map(p => p.name), ["0047_new", "0048_newer"]);
  assert.ok(reads.every(r => r.startsWith("h1:")));
  assert.deepEqual(await pendingMigrations(task(), deps(300).d), []);
  assert.deepEqual(await pendingMigrations({ repos: {} } as unknown as CodingTask, d), []);
});

test("applying records each file like Drizzle's migrator, in order", async () => {
  const { d, applied } = deps(100);
  assert.deepEqual(await applyMigrations(task(), ["0047_new", "0048_newer"], d), { applied: ["0047_new", "0048_newer"] });
  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0]!.map(m => m.when), [200, 300]);
  assert.equal(applied[0]![0]!.hash, createHash("sha256").update(files["src/db/migrations/0047_new.sql"]!).digest("hex"));
});

test("a migration file the journal doesn't list is refused, never silently skipped", async () => {
  const handMade = { status: "ready", repos: { backend: { base: "b", head: "h1", files: [{ path: "src/db/migrations/0049_by_hand.sql", status: "added" }] } } } as unknown as CodingTask;
  await assert.rejects(pendingMigrations(handMade, deps(100).d), /0049_by_hand\.sql.*db:generate/);
});

test("nothing runs unless the task is ready and the files are exactly what the admin saw", async () => {
  const { d, applied } = deps(100);
  await assert.rejects(applyMigrations(task(), ["0047_new"], d), /changed since/i);
  await assert.rejects(applyMigrations(task("working"), ["0047_new", "0048_newer"], d), /ready/i);
  assert.equal(applied.length, 0);
  assert.deepEqual(await applyMigrations(task(), [], deps(300).d), { applied: [] });
});
