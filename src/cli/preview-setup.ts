// npm run preview:setup -- --email you@example.com --name "Your Name"
// Gets the TEST database (PREVIEW_DATABASE_URL in backend/.env) ready for Coding desk previews: creates the tables and
// an admin account to sign in with on previews. Never touches the live database. Asks for a password (typed, hidden);
// run it again with the same email to choose a new one.
import "dotenv/config";

const test = process.env.PREVIEW_DATABASE_URL?.trim();
const place = (url: string | undefined) => {
  if (!url) return "";
  const u = new URL(url);
  // The Supabase project: in the user name through the pooler (postgres.<project>), in the host when direct (db.<project>.supabase.co).
  return u.username.split(".")[1] ?? /^db\.([^.]+)\.supabase\.co$/.exec(u.hostname)?.[1] ?? u.hostname;
};
const i = process.argv.indexOf("--email");
const email = i === -1 ? undefined : process.argv[i + 1]?.trim().toLowerCase();
if (!test) {
  console.error("PREVIEW_DATABASE_URL is empty. Put the test project's connection string (transaction pooler, port 6543) in backend/.env.");
  process.exit(1);
}
if ([process.env.DATABASE_URL, process.env.DIRECT_DATABASE_URL].some(live => place(live) === place(test))) {
  console.error("PREVIEW_DATABASE_URL points at the live database. Use a separate Supabase project for previews.");
  process.exit(1);
}
if (!email) {
  console.error('Usage: npm run preview:setup -- --email you@example.com --name "Your Name"');
  process.exit(1);
}

// Everything below runs the way a preview does: only PREVIEW_* settings exist (see config/env.ts).
process.env.VERCEL_ENV = "preview";
process.argv.push("--preview");
await import("./migrate.js");
if (process.exitCode) process.exit();
const { upsertInvitation } = await import("../modules/users/user.repository.js");
await upsertInvitation({ email, role: "admin", invitedBy: "preview-setup", note: "Signs in on Coding desk previews" });
await import("./create-user.js");
