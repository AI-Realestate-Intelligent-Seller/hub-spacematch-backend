// npm run test:coding — a Coding desk task's database change: Approve puts the migrations the live database hasn't run
// on it (additions only, recorded like Drizzle's migrator), a failed merge undoes them, Reject undoes the test database.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  hashOf, type Migration, type MigrationDeps, pendingMigrations, type Target, undoLiveDatabase, undoOf, undoTestDatabase, updateLiveDatabase,
} from "../../src/modules/coding/coding.migrations.js";
import type { CodingTask } from "../../src/modules/coding/coding.model.js";

const journal = JSON.stringify({ entries: [
  { idx: 46, when: 100, tag: "0046_old" }, { idx: 47, when: 200, tag: "0047_new" }, { idx: 48, when: 300, tag: "0048_newer" },
] });
const files: Record<string, string> = {
  "src/db/migrations/meta/_journal.json": journal,
  "src/db/migrations/0046_old.sql": "CREATE TABLE old (id text);",
  "src/db/migrations/0047_new.sql": "CREATE TABLE a (id text);--> statement-breakpoint\nCREATE INDEX a_i ON a (id);",
  "src/db/migrations/0048_newer.sql": "ALTER TABLE a ADD COLUMN b int;",
};

function deps(last = 100) {
  const applied: Migration[][] = [];
  const undone: { target: Target; names: string[] }[] = [];
  const reads: string[] = [];
  const d: MigrationDeps = {
    readFile: async (path, ref) => (reads.push(`${ref}:${path}`), files[path] ?? null),
    lastApplied: async () => last,
    apply: async list => void applied.push(list),
    undo: async (target, list) => (undone.push({ target, names: list.map(m => m.name) }), list.length),
  };
  return { d, applied, undone, reads };
}
const task = (added = ["0047_new", "0048_newer"]) =>
  ({ status: "ready", repos: { backend: { base: "b", head: "h1", files: added.map(n => ({ path: `src/db/migrations/${n}.sql`, status: "added" })) } } }) as unknown as CodingTask;

// What `npm run db:generate` wrote for Coding desk task #16 (vendor notes).
const vendorNotes = `CREATE TABLE "vendor_notes" (
	"id" serial PRIMARY KEY NOT NULL,
	"vendor_id" integer NOT NULL,
	"body" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vendor_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "vendor_notes" ADD CONSTRAINT "vendor_notes_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_notes" ADD CONSTRAINT "vendor_notes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vendor_notes_vendor_idx" ON "vendor_notes" USING btree ("vendor_id");`;
const m = (sql: string): Migration => ({ name: "0099_x", when: 1, sql });

test("a new table undoes with one DROP TABLE: its indexes, constraints and row security go with it", () => {
  assert.deepEqual(undoOf(m(vendorNotes)), ['DROP TABLE IF EXISTS "vendor_notes"']);
});

test("additions to existing tables undo one by one, newest first", () => {
  const sql = [
    `CREATE TYPE "public"."tone" AS ENUM('calm', 'loud');`,
    `ALTER TABLE "users" ADD COLUMN "tone" "tone" DEFAULT 'calm' NOT NULL;`,
    `UPDATE "users" SET "tone" = 'loud' WHERE "role" = 'admin';`,
    `ALTER TABLE "users" ADD CONSTRAINT "users_x_fk" FOREIGN KEY ("x") REFERENCES "public"."a"("id");`,
    `CREATE UNIQUE INDEX "users_tone_idx" ON "users" USING btree ("tone");`,
    `ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;`,
  ].join("--> statement-breakpoint\n");
  assert.deepEqual(undoOf(m(sql)), [
    'DROP INDEX IF EXISTS "users_tone_idx"',
    'ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_x_fk"',
    'ALTER TABLE "users" DROP COLUMN IF EXISTS "tone"',
    'DROP TYPE IF EXISTS "public"."tone"',
  ]);
});

test("anything that changes or removes what's there is refused, with a sentence an admin can act on", () => {
  for (const sql of [
    `DROP TABLE "listings";`,
    `ALTER TABLE "users" DROP COLUMN "phone";`,
    `ALTER TABLE "users" ALTER COLUMN "phone" SET NOT NULL;`,
    `ALTER TABLE "users" RENAME COLUMN "phone" TO "mobile";`,
    `ALTER TABLE "users" ADD COLUMN "a" int, DROP COLUMN "b";`, // two actions in one
    `ALTER TABLE "users" ADD COLUMN "a" int; DROP TABLE "listings";`, // a second statement riding along
    `UPDATE "users" SET "role" = 'admin';`, // an existing column
    `UPDATE "users" SET "a" = 1, "role" = 'admin';`,
    `DELETE FROM "users";`,
    `INSERT INTO "users" ("id") VALUES ('x');`,
    `TRUNCATE "users";`,
    `CREATE TABLE IF NOT EXISTS "a" ("id" text);`, // may have done nothing: can't be undone
    `CREATE INDEX IF NOT EXISTS "i" ON "users" ("id");`,
    `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "a" int;`,
    `GRANT ALL ON "users" TO anon;`,
    `CREATE OR REPLACE FUNCTION f() RETURNS int AS $$ select 1 $$ LANGUAGE sql;`,
  ]) {
    assert.throws(() => undoOf(m(sql)), /changes or removes something that's already there.*developer/s, sql);
  }
  // Filling in what this change adds is fine.
  assert.doesNotThrow(() => undoOf(m(`CREATE TABLE "n" ("id" text);--> statement-breakpoint\nINSERT INTO "n" ("id") VALUES ('a; b');`)));
  assert.doesNotThrow(() => undoOf(m(`ALTER TABLE "users" ADD COLUMN "a" int;--> statement-breakpoint\nUPDATE "users" SET "a" = coalesce(1, 2) WHERE "id" = 'x, "role" = y';`)));
});

test("only migrations newer than the live database's last one are pending, read at the task's head", async () => {
  const { d, reads } = deps(100);
  assert.deepEqual((await pendingMigrations(task(), d)).map(p => p.name), ["0047_new", "0048_newer"]);
  assert.ok(reads.every(r => r.startsWith("h1:")));
  assert.deepEqual(await pendingMigrations(task(), deps(300).d), []);
  assert.deepEqual(await pendingMigrations({ repos: {} } as unknown as CodingTask, d), []);
});

test("a migration file the journal doesn't list is refused, never silently skipped", async () => {
  await assert.rejects(pendingMigrations(task(["0049_by_hand"]), deps(100).d), /0049_by_hand\.sql.*db:generate/);
});

test("Approve applies the pending migrations in order, recorded like Drizzle's migrator", async () => {
  const { d, applied } = deps(100);
  const added = await updateLiveDatabase(task(), d);
  assert.deepEqual(added.map(a => a.name), ["0047_new", "0048_newer"]);
  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0]!.map(a => a.when), [200, 300]);
  assert.equal(hashOf(applied[0]![0]!), createHash("sha256").update(files["src/db/migrations/0047_new.sql"]!).digest("hex"));
  assert.deepEqual(await updateLiveDatabase(task(), deps(300).d), []); // already there: nothing runs
});

test("Approve runs nothing at all when one migration isn't an addition", async () => {
  const before = files["src/db/migrations/0048_newer.sql"];
  files["src/db/migrations/0048_newer.sql"] = `ALTER TABLE "a" DROP COLUMN "id";`;
  try {
    const { d, applied } = deps(100);
    await assert.rejects(updateLiveDatabase(task(), d), /0048_newer.*developer/s);
    assert.equal(applied.length, 0);
  } finally {
    files["src/db/migrations/0048_newer.sql"] = before!;
  }
});

test("a live database refusal comes back as a plain error and nothing is approved", async () => {
  const { d } = deps(100);
  d.apply = async () => { throw new Error('relation "vendors" does not exist'); };
  await assert.rejects(updateLiveDatabase(task(), d), /refused the change, so nothing was approved: relation "vendors"/);
});

test("a failed merge undoes exactly what Approve added, on the live database", async () => {
  const { d, undone } = deps(100);
  const added = await updateLiveDatabase(task(), d);
  assert.equal(await undoLiveDatabase(added, d), 2);
  assert.deepEqual(undone, [{ target: "live", names: ["0047_new", "0048_newer"] }]);
});

test("Reject undoes only the task's own migrations, on the test database", async () => {
  const { d, undone } = deps(100);
  assert.equal(await undoTestDatabase(task(["0048_newer"]), d), 1);
  assert.deepEqual(undone, [{ target: "test", names: ["0048_newer"] }]);
  assert.equal(await undoTestDatabase(task([]), d), 0); // no database change: nothing to do
  assert.equal(undone.length, 1);
});
