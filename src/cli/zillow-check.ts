// Operator tool: read one Zillow page like "Connect to Zillow" does (or the plain Mon/Thu check with --plain),
// without touching the database.
//   npm run zillow:check -- --address "6454 N Sacramento Ave #1, Chicago, IL 60645"
//   npm run zillow:check -- --address "..." --url https://www.zillow.com/homedetails/...
//   add --shots ./zillow-shots to save a screenshot + HTML of every bot check (Firecrawl: its markdown + raw HTML)
//   add --plain for the plain one-try check (no proxy, no disguise)
//   add --firecrawl or --stealth to force one; by default it uses what the button uses
//   (Firecrawl when FIRECRAWL_API_KEY is set, else the proxy + disguised browser)
// Uses ZILLOW_PROXY_URL / ZILLOW_MAX_ATTEMPTS from .env (override on the command line, e.g.
// ZILLOW_MAX_ATTEMPTS=1 npm run zillow:check -- ...).
import { config } from "../config/index.js";
import { closeBrowser } from "../modules/cma-builder/providers/browser/browser-pool.js";
import { connectMode, type ReadMode, readZillowPage } from "../modules/listings/listing.zillow.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i !== -1) return process.argv[i + 1];
  return process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
}

const address = arg("address");
const url = arg("url");
const shotsDir = arg("shots");
const has = (f: string) => process.argv.includes(`--${f}`);
const mode: ReadMode = has("plain") ? "plain" : has("firecrawl") ? "firecrawl" : has("stealth") ? "stealth" : connectMode();
if (!address) {
  console.error('Usage: npm run zillow:check -- --address "123 Main St, Chicago, IL 60601" [--url https://www.zillow.com/homedetails/...]');
  process.exit(2);
}

const { proxyUrl, maxAttempts } = config.zillowCheck;
const stealth = mode === "stealth";
if (mode === "firecrawl") console.log(`mode: firecrawl · proxy: ${config.firecrawl.proxy} · key: ${config.firecrawl.apiKey ? "set" : "MISSING"}`);
else console.log(`mode: ${mode} · proxy: ${proxyUrl && stealth ? new URL(proxyUrl.replaceAll("{session}", "x")).host : "none (direct)"} · attempts: ${stealth ? maxAttempts : 1}`);

const ac = new AbortController();
process.on("SIGINT", () => ac.abort());
const started = Date.now();
try {
  const r = await readZillowPage(address, url, ac.signal, {
    mode,
    shotsDir,
    onAttempt: (n, a) => {
      if (a) console.log(`attempt ${n}: ${a.result}${"message" in a ? ` · ${a.message}` : ""} (${Math.round((Date.now() - started) / 1000)} s)`);
    },
  });
  console.log(JSON.stringify(r, null, 2));
  process.exitCode = r.result === "ok" ? 0 : 1;
} finally {
  await closeBrowser();
}
