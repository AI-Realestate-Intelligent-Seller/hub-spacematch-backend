// End-to-end test for the "Set up your tools" checklist. Usage (from backend/):
// start the API with MAIL_MODE=off, then
//   node tests/tool-setup.e2e.mjs http://localhost:4000
// Creates throwaway zz-e2e-* accounts and deletes everything it creates. Never run against production.
import { createRequire } from "node:module";
const require = createRequire(process.cwd() + "/package.json");
require("dotenv").config({ quiet: true });
const pg = require("postgres"); const postgres = pg.default ?? pg;

const API = process.argv[2] ?? "http://localhost:4000";
const ORIGIN = "http://localhost:5173";
const DOMAIN = (process.env.AUTH_ALLOWED_DOMAINS ?? "linchpin.net").split(",")[0].trim();
const ts = Date.now();
const AGENT = `zz-e2e-tools-${ts}@${DOMAIN}`;
const OTHER = `zz-e2e-tools2-${ts}@${DOMAIN}`;
const PW = "Test-password-123";
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, ssl: "require" });

let failures = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!ok) failures++; };
async function call(method, path, body, cookie) {
  const res = await fetch(API + path, { method, headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, cookie: (res.headers.getSetCookie?.() ?? []).map(c => c.split(";")[0]).join("; ") };
}
const fields = r => (r.json?.error?.details ?? []).map(d => d.path).join(",");
async function account(email, name) {
  await call("POST", "/api/v1/auth/sign-up/email", { name, email, password: PW });
  await sql`update users set email_verified = true, role = 'agent' where email = ${email}`;
  const r = await call("POST", "/api/v1/auth/sign-in/email", { email, password: PW });
  if (r.status !== 200) throw new Error(`sign-in failed for ${email}: ${r.status}`);
  return r.cookie;
}

try {
  const agent = await account(AGENT, "Zz Tools");
  const other = await account(OTHER, "Zz Tools Two");

  let r = await call("GET", "/api/v1/tool-setup");
  check("signed-out is refused", r.status === 401);
  r = await call("GET", "/api/v1/tool-setup", null, agent);
  check("new user starts with nothing ticked", r.status === 200 && Array.isArray(r.json) && r.json.length === 0, JSON.stringify(r.json));
  r = await call("PATCH", "/api/v1/tool-setup", { tool: "Lofty", done: true }, agent);
  check("tick one", r.status === 200 && JSON.stringify(r.json) === '["Lofty"]', JSON.stringify(r.json));
  r = await call("PATCH", "/api/v1/tool-setup", { tool: "Lofty", done: true }, agent);
  check("ticking twice keeps one", r.status === 200 && r.json.length === 1, JSON.stringify(r.json));
  r = await call("PATCH", "/api/v1/tool-setup", { tool: "Gmail", done: true }, agent);
  r = await call("GET", "/api/v1/tool-setup", null, agent);
  check("list is saved", r.status === 200 && r.json.includes("Lofty") && r.json.includes("Gmail"), JSON.stringify(r.json));
  r = await call("GET", "/api/v1/tool-setup", null, other);
  check("another user's list is separate", r.status === 200 && r.json.length === 0, JSON.stringify(r.json));
  r = await call("PATCH", "/api/v1/tool-setup", { tool: "Lofty", done: false }, agent);
  check("untick", r.status === 200 && JSON.stringify(r.json) === '["Gmail"]', JSON.stringify(r.json));
  r = await call("PATCH", "/api/v1/tool-setup", { tool: "", done: true }, agent);
  check("empty tool name refused", r.status === 400 && fields(r) === "tool", fields(r));
  r = await call("PATCH", "/api/v1/tool-setup", { tool: "x".repeat(61), done: true }, agent);
  check("tool name over 60 refused", r.status === 400 && fields(r) === "tool", fields(r));
  r = await call("PATCH", "/api/v1/tool-setup", { tool: "Lofty", done: "yes" }, agent);
  check("done must be true/false", r.status === 400 && fields(r) === "done", fields(r));
} finally {
  const emails = [AGENT, OTHER];
  await sql`delete from app_settings where key in ${sql(emails.map(e => `toolsetup:${e}`))}`;
  await sql`delete from users where email in ${sql(emails)}`;
  await sql.end();
}
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
