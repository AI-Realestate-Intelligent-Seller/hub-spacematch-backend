// End-to-end test for the listing Neighborhood & marketing plan API. Usage (from backend/):
// start the API with MAIL_MODE=off, then
//   node tests/listing-plans.e2e.mjs http://localhost:4000
// Never calls Claude, even with `npm run worker` running: the build job slot is reserved with a job that
// only becomes due tomorrow (so the API doesn't queue another and no worker can claim it), and a finished
// plan is simulated in the database. Creates throwaway zz-e2e-* accounts/listings and deletes everything it creates.
import { createRequire } from "node:module";
const require = createRequire(process.cwd() + "/package.json");
require("dotenv").config({ quiet: true });
const pg = require("postgres"); const postgres = pg.default ?? pg;

const API = process.argv[2] ?? "http://localhost:4000";
const ORIGIN = "http://localhost:5173";
const DOMAIN = (process.env.AUTH_ALLOWED_DOMAINS ?? "linchpin.net").split(",")[0].trim();
const ts = Date.now();
const AGENT = `zz-e2e-plan-${ts}@${DOMAIN}`;
const OTHER = `zz-e2e-plan2-${ts}@${DOMAIN}`;
const OPS = `zz-e2e-planops-${ts}@${DOMAIN}`;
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
const msg = r => r.json?.error?.message ?? "";
async function account(email, name, role) {
  await call("POST", "/api/v1/auth/sign-up/email", { name, email, password: PW });
  await sql`update users set email_verified = true, role = ${role} where email = ${email}`;
  const r = await call("POST", "/api/v1/auth/sign-in/email", { email, password: PW });
  if (r.status !== 200) throw new Error(`sign-in failed for ${email}: ${r.status}`);
  return r.cookie;
}

let listingId;
try {
  const agent = await account(AGENT, "Zz Plan Agent", "agent");
  const other = await account(OTHER, "Zz Plan Other", "agent");
  const ops = await account(OPS, "Zz Plan Ops", "ops");

  // @example.com seller: the automatic plan on create is skipped, so no build is queued by itself.
  let r = await call("POST", "/api/v1/listings", { address: "2445 N Lincoln Ave, Chicago, IL 60614", priceCents: 64900000, sellerName: "Zz Seller", sellerEmail: "zz-seller@example.com" }, agent);
  check("create test listing", r.status === 201, `status ${r.status}`);
  listingId = r.json.id;
  const P = `/api/v1/listings/${listingId}/plan`;

  r = await call("GET", P);
  check("signed-out is refused", r.status === 401);
  r = await call("GET", P, null, agent);
  check("no plan yet, 6 builds left, prompt and listing returned", r.status === 200 && r.json.plan === null && r.json.buildsLeft === 6 && /I just took this listing/.test(r.json.prompt) && r.json.listing.price === "$649,000", JSON.stringify({ s: r.status, b: r.json.buildsLeft, p: r.json.listing?.price }));
  r = await call("GET", P, null, other);
  check("another agent can't see it", r.status === 404, `status ${r.status}`);
  r = await call("POST", P, {}, other);
  check("another agent can't build it", r.status === 404, `status ${r.status}`);
  r = await call("GET", P, null, ops);
  check("ops can see it, no build limit", r.status === 200 && r.json.buildsLeft === null, JSON.stringify(r.json.buildsLeft));

  r = await call("POST", P, { notes: "x".repeat(1501) }, agent);
  check("notes over 1500 refused", r.status === 400 && fields(r) === "notes", fields(r));
  r = await call("POST", P, { neighborhood: "x".repeat(121) }, agent);
  check("neighborhood over 120 refused", r.status === 400 && fields(r) === "neighborhood", fields(r));

  // Reserve the build job slot with a job due tomorrow: no worker will run a real (paid) build for this test.
  const reserve = () => sql`insert into jobs (id, kind, payload, run_at) values (${`zz-e2e-${Date.now()}`}, 'listingPlans.build', ${sql.json({ listingId })}, now() + interval '1 day')`;
  await reserve();
  r = await call("POST", P, { neighborhood: "  Lincoln Park ", notes: "Two-car garage, rehabbed 2024" }, agent);
  check("build requested", r.status === 202 && r.json.plan?.status === "queued" && r.json.plan.builds === 1 && r.json.buildsLeft === 5 && r.json.plan.step === "Starting…", JSON.stringify({ s: r.status, plan: r.json.plan?.status, b: r.json.buildsLeft }));
  check("hints saved (trimmed)", r.json.plan?.neighborhood === "Lincoln Park" && r.json.plan.notes === "Two-car garage, rehabbed 2024", `${r.json.plan?.neighborhood}|${r.json.plan?.notes}`);
  const jobs = await sql`select kind, status from jobs where payload->>'listingId' = ${listingId} and kind = 'listingPlans.build'`;
  check("one build job waiting (no duplicate queued)", jobs.length === 1 && jobs[0].status === "queued", JSON.stringify(jobs));

  r = await call("POST", P, {}, agent);
  check("second request while building is refused", r.status === 400 && /already being built/.test(msg(r)), msg(r));

  // Simulate a failed build that used the last of the agent's builds.
  await sql`update listing_plans set status = 'error', error = 'test failure', builds = 6 where listing_id = ${listingId}`;
  r = await call("GET", P, null, agent);
  check("error shown, 0 builds left", r.json.plan?.status === "error" && r.json.plan.error === "test failure" && r.json.buildsLeft === 0, JSON.stringify({ st: r.json.plan?.status, b: r.json.buildsLeft }));
  r = await call("POST", P, {}, agent);
  check("agent over the limit is refused", r.status === 400 && /used its 6 plan builds/.test(msg(r)), msg(r));
  r = await call("POST", P, {}, ops);
  check("ops can rebuild past the limit", r.status === 202 && r.json.plan?.status === "queued" && r.json.plan.builds === 7, JSON.stringify({ s: r.status, b: r.json.plan?.builds }));

  // Simulate a finished build.
  const plan = { headline: "Garage, yard and the 606 in one", sources: [] };
  await sql`update listing_plans set status = 'ready', step = null, plan = ${sql.json(plan)}, facts = ${sql.json({ neighborhood: "Lincoln Park" })}, finished_at = now() where listing_id = ${listingId}`;
  r = await call("GET", P, null, agent);
  check("finished plan returned", r.json.plan?.status === "ready" && r.json.plan.plan?.headline === plan.headline && r.json.plan.facts?.neighborhood === "Lincoln Park" && typeof r.json.plan.finishedAt === "number", JSON.stringify(r.json.plan?.status));
  r = await call("GET", "/api/v1/listings/does-not-exist/plan", null, agent);
  check("unknown listing → 404", r.status === 404, `status ${r.status}`);
} finally {
  const emails = [AGENT, OTHER, OPS];
  const ids = (await sql`select id from listings where agent_email in ${sql(emails)}`).map(r => r.id);
  if (ids.length) {
    await sql`delete from jobs where payload->>'listingId' in ${sql(ids)}`;
    await sql`delete from listings where id in ${sql(ids)}`; // listing_plans rows go with them (cascade)
  }
  await sql`delete from jobs where payload->>'email' in ${sql(emails)}`;
  await sql`delete from users where email in ${sql(emails)}`;
  await sql.end();
}
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
