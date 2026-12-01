// End-to-end test for "Talk it in" (voice fill). Usage (from backend/), with the API running:
//   npm run test:voice-fill -- http://localhost:4000          (free: access + validation only)
//   npm run test:voice-fill -- http://localhost:4000 --live   (also: mints a real ElevenLabs token, opens the
//      live-transcription socket without sending audio, and parses one short transcript with Claude: ~1-2 cents)
// Creates throwaway zz-e2e-* accounts and deletes them. Never run against production.
import { createRequire } from "node:module";
const require = createRequire(process.cwd() + "/package.json");
require("dotenv").config({ quiet: true });
const pg = require("postgres"); const postgres = pg.default ?? pg;

const API = process.argv.find(a => a.startsWith("http")) ?? "http://localhost:4000";
const LIVE = process.argv.includes("--live");
const ORIGIN = "http://localhost:5173";
const DOMAIN = (process.env.AUTH_ALLOWED_DOMAINS ?? "linchpin.net").split(",")[0].trim();
const ts = Date.now();
const AGENT = `zz-e2e-voice-${ts}@${DOMAIN}`;
const GUEST = `zz-e2e-voiceguest-${ts}@${DOMAIN}`;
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
async function account(email, name, role) {
  await call("POST", "/api/v1/auth/sign-up/email", { name, email, password: PW });
  await sql`update users set email_verified = true, role = ${role} where email = ${email}`;
  const r = await call("POST", "/api/v1/auth/sign-in/email", { email, password: PW });
  if (r.status !== 200) throw new Error(`sign-in failed for ${email}: ${r.status}`);
  return r.cookie;
}
const saleBase = { mode: "sale", kind: "residential", today: "Tuesday, December 1, 2026 (2026-12-01)", options: { propertyTypes: ["Single family", "Condo"], conditions: ["Excellent", "Average"], basements: ["Finished", "None"], purposes: ["Listing"], upgradeItems: ["Kitchen", "Roof"] } };

try {
  const agent = await account(AGENT, "Zz Voice", "agent");
  const guest = await account(GUEST, "Zz Voice Guest", "guest");

  let r = await call("POST", "/api/v1/voice-fill/session", {});
  check("session: signed-out is refused", r.status === 401);
  r = await call("POST", "/api/v1/voice-fill/session", {}, guest);
  check("session: guests are refused", r.status === 403, `status ${r.status}`);
  r = await call("POST", "/api/v1/voice-fill/session", { keyterms: Array(51).fill("x") }, agent);
  check("session: over 50 key terms refused", r.status === 400 && fields(r) === "keyterms", fields(r));
  r = await call("POST", "/api/v1/voice-fill/session", { vadSilenceSeconds: 5 }, agent);
  check("session: pause outside 0.3–3 s refused", r.status === 400 && fields(r) === "vadSilenceSeconds", fields(r));

  r = await call("POST", "/api/v1/voice-fill/parse", { ...saleBase, transcript: "1234 Ashland" });
  check("parse: signed-out is refused", r.status === 401);
  r = await call("POST", "/api/v1/voice-fill/parse", { ...saleBase, transcript: "1234 Ashland" }, guest);
  check("parse: guests are refused", r.status === 403, `status ${r.status}`);
  r = await call("POST", "/api/v1/voice-fill/parse", { ...saleBase, mode: "rent", transcript: "1234 Ashland" }, agent);
  check("parse: unknown mode refused", r.status === 400 && fields(r) === "mode", fields(r));
  r = await call("POST", "/api/v1/voice-fill/parse", { ...saleBase, transcript: "x".repeat(20_001) }, agent);
  check("parse: transcript over 20,000 refused", r.status === 400 && fields(r) === "transcript", fields(r));
  r = await call("POST", "/api/v1/voice-fill/parse", { ...saleBase, transcript: "  hi  " }, agent);
  check("parse: too short to read", r.status === 400 && /didn't catch enough/.test(r.json?.error?.message ?? ""), r.json?.error?.message);

  if (LIVE) {
    r = await call("POST", "/api/v1/voice-fill/session", { languageCode: "en", keyterms: ["Evanston", "SpaceMatch", "HOA"], vadSilenceSeconds: 1.2 }, agent);
    const url = r.json?.url ?? "";
    check("live: session URL minted", r.status === 200 && url.startsWith("wss://api.elevenlabs.io/v1/speech-to-text/realtime?") && /[?&]token=/.test(url), `status ${r.status} ${r.json?.error?.message ?? ""}`);
    if (typeof WebSocket === "undefined") {
      console.log("SKIP  live: socket check (run with node --experimental-websocket)");
    } else if (url) {
      const result = await new Promise(resolve => {
        const ws = new WebSocket(url);
        const done = v => { clearTimeout(t); try { ws.close(); } catch {} resolve(v); };
        const t = setTimeout(() => done("timeout"), 10_000);
        ws.onmessage = e => { const m = JSON.parse(String(e.data)); done(m.message_type === "session_started" ? "started" : `${m.message_type}: ${m.error ?? ""}`); };
        ws.onclose = e => done(`closed ${e.code} ${e.reason}`);
      });
      check("live: ElevenLabs accepts the session (session_started)", result === "started", result);
    }
    r = await call("POST", "/api/v1/voice-fill/parse", { ...saleBase, transcript: "It's 1234 Ashland Ave in Evan stun, single family, 3 beds no wait 4 beds, two and a half baths, kitchen redone in 2022, seller wants 650 thousand, need it by Friday. That's it." }, agent);
    const f = r.json ?? {};
    check("live: transcript parsed into fields", r.status === 200 && f.street === "1234 Ashland Ave" && f.city === "Evanston" && f.beds === "4" && f.bathsFull === "2" && f.bathsHalf === "1" && f.sellerPriceExpectation === "650000" && f.propertyType === "Single family", JSON.stringify({ s: r.status, street: f.street, city: f.city, beds: f.beds, baths: `${f.bathsFull}/${f.bathsHalf}`, price: f.sellerPriceExpectation, type: f.propertyType, err: f.error?.message }));
    check("live: upgrade mapped to the checklist with its year", Array.isArray(f.upgrades) && f.upgrades.some(u => u.item === "Kitchen" && u.year === "2022"), JSON.stringify(f.upgrades));
    check("live: 'Friday' resolved to a date", /^2026-12-0[4]$/.test(f.neededBy ?? ""), f.neededBy);
  }
} finally {
  const emails = [AGENT, GUEST];
  await sql`delete from users where email in ${sql(emails)}`;
  await sql.end();
}
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
