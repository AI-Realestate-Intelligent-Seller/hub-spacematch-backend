// npm run db:migrate:run — applies pending migrations with drizzle's own migrator and prints the real error if one
// fails. Same files and history table as `npm run db:migrate` (drizzle-kit), which can stop without printing why.
import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

// --preview (the last step of every Vercel build, see vercel-build in package.json): brings the TEST database up to
// date on preview builds, so a Coding desk branch with a new table can be tried. Does nothing on production builds.
const preview = process.argv.includes("--preview");
if (preview && (process.env.VERCEL_ENV !== "preview" || !process.env.PREVIEW_DATABASE_URL)) {
  console.log("Not a preview with a test database: no migrations run.");
  process.exit(0);
}
const url = preview ? process.env.PREVIEW_DATABASE_URL : process.env.DIRECT_DATABASE_URL;
if (!url) {
  console.error("DIRECT_DATABASE_URL is empty. Migrations need the direct connection (port 5432).");
  process.exit(1);
}
const sql = postgres(url, { max: 1, ssl: "require", prepare: !preview, onnotice: () => {} });
try {
  const before = await sql`select count(*)::int as n from drizzle.__drizzle_migrations`.catch(() => [{ n: 0 }]);
  await migrate(drizzle(sql), { migrationsFolder: "./src/db/migrations", migrationsTable: "__drizzle_migrations", migrationsSchema: "drizzle" });
  const [after] = await sql`select count(*)::int as n from drizzle.__drizzle_migrations`;
  const applied = (after?.n ?? 0) - (before[0]?.n ?? 0);
  console.log(applied ? `Applied ${applied} migration(s). The database is up to date.` : "Nothing to apply. The database is up to date.");
} catch (error) {
  const e = error as Error & { cause?: Error };
  console.error("Migration failed:", e.message, e.cause?.message ?? "");
  process.exitCode = 1;
} finally {
  await sql.end();
}
