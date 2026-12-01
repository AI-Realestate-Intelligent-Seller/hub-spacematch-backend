// Headless Chromium for comparable collection. Runs only in the worker process (npm run worker),
// never inside an API request. Each job gets its own isolated browser context (no shared cookies or
// storage), every request leaving the approved hosts is blocked (SSRF / unsafe navigation), downloads
// and pop-ups are refused, and the context is always closed, even on timeout, error or cancel.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { config } from "../../../../config/index.js";
import { logger } from "../../../../utils/logger.js";
import { CancelledError, ProviderError } from "../provider.types.js";

// Two browsers: "plain" (CMA/MRED/exports, real headless UA) and "stealth" (Zillow; full Chromium build in new
// headless mode with the automation flag off). Each is launched on first use.
type Kind = "plain" | "stealth";
const browsers: Partial<Record<Kind, Browser>> = {};
const launchingBy: Partial<Record<Kind, Promise<Browser>>> = {};
let active = 0;
const waiting: (() => void)[] = [];
let idleTimer: NodeJS.Timeout | undefined;
/** Open contexts (for tests and shutdown). */
export const openContexts = new Set<BrowserContext>();

/** Running as a serverless function (Vercel or AWS Lambda), where there is no system browser. */
const serverless = () => Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

async function getBrowser(kind: Kind = "plain"): Promise<Browser> {
  const have = browsers[kind];
  if (have?.isConnected()) return have;
  launchingBy[kind] ??= (async () => {
    // Loaded lazily: only report exports and browser sources need a browser.
    const { chromium } = await import("playwright-core");
    const base = ["--disable-dev-shm-usage", "--no-first-run", "--disable-extensions", "--disable-background-networking", "--js-flags=--max-old-space-size=384"];
    let executablePath = config.cmaBuilder.browserExecutable;
    let args = base;
    if (!executablePath && serverless()) {
      // Vercel / AWS Lambda: no system Chromium. @sparticuz/chromium ships one built for that runtime
      // (unpacked to /tmp on first use). Its version matches playwright-core's Chromium (143).
      const sparticuz = (await import("@sparticuz/chromium")).default;
      sparticuz.setGraphicsMode = false;
      // The binary's folder, named file by file so Vercel's file tracing bundles every archive.
      const bin = [
        new URL("../../../../../node_modules/@sparticuz/chromium/bin/chromium.br", import.meta.url),
        new URL("../../../../../node_modules/@sparticuz/chromium/bin/al2023.tar.br", import.meta.url),
        new URL("../../../../../node_modules/@sparticuz/chromium/bin/fonts.tar.br", import.meta.url),
        new URL("../../../../../node_modules/@sparticuz/chromium/bin/swiftshader.tar.br", import.meta.url),
      ];
      const dir = fileURLToPath(new URL(".", bin[0]));
      executablePath = await sparticuz.executablePath(existsSync(fileURLToPath(bin[0]!)) ? dir : undefined);
      // "--single-process" kills the whole browser when one page's context closes, so a warm
      // function's second export would fail; Vercel's memory doesn't need it.
      args = [...sparticuz.args.filter(a => a !== "--single-process"), ...base];
    }
    const stealth = kind === "stealth";
    if (stealth) args = [...args.filter(a => a !== "--disable-extensions"), "--disable-blink-features=AutomationControlled", "--window-size=1536,864"];
    // Stealth: the full Chromium build ("chromium" channel = new headless) unless a binary is configured.
    const b = await chromium.launch({ headless: true, executablePath, args, ...(stealth && !executablePath ? { channel: "chromium" } : {}), ...(stealth ? { ignoreDefaultArgs: ["--enable-automation"] } : {}) });
    b.on("disconnected", () => {
      if (browsers[kind] === b) delete browsers[kind];
    });
    browsers[kind] = b;
    return b;
  })().finally(() => {
    delete launchingBy[kind];
  });
  return launchingBy[kind]!;
}

/** Concurrency limit (CMA_BROWSER_CONCURRENCY): extra jobs wait their turn. */
async function acquire(signal: AbortSignal) {
  if (idleTimer) clearTimeout(idleTimer);
  if (active < config.cmaBuilder.browserConcurrency) {
    active++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const go = () => {
      signal.removeEventListener("abort", stop);
      active++;
      resolve();
    };
    const stop = () => {
      const i = waiting.indexOf(go);
      if (i >= 0) waiting.splice(i, 1);
      reject(new CancelledError());
    };
    waiting.push(go);
    signal.addEventListener("abort", stop, { once: true });
  });
}

function release() {
  active--;
  const next = waiting.shift();
  if (next) next();
  else if (active === 0) {
    // Free the browser's memory when nothing has used it for a minute.
    idleTimer = setTimeout(() => void closeBrowser(), 60_000);
    idleTimer.unref();
  }
}

export async function closeBrowser() {
  for (const kind of Object.keys(browsers) as Kind[]) {
    const b = browsers[kind];
    delete browsers[kind];
    if (b) await b.close().catch(() => {});
  }
}

/** "connectmls3.mredllc.com" matches "*.mredllc.com" and "mredllc.com". */
export function hostAllowed(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase();
  return allowed.some(a => {
    const x = a.toLowerCase();
    return x.startsWith("*.") ? h === x.slice(2) || h.endsWith(x.slice(1)) : h === x;
  });
}

export type BrowserSession = { page: Page; context: BrowserContext; blocked: string[] };

/**
 * Disguise for public-page readers (Zillow only; never MRED/CMA sources): a normal desktop Chrome
 * fingerprint, an optional proxy, and no images/media/fonts (saves proxy bandwidth).
 */
export type Stealth = { proxy?: { server: string; username?: string; password?: string }; timezoneId?: string };

/** Desktop Chrome UA for the bundled Chromium's major version (headless says "HeadlessChrome"). */
function chromeUA(version: string) {
  const major = version.split(".")[0] || "143";
  return { major, ua: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36` };
}

/** Runs in every page before its own scripts: hides the usual headless/automation tells. */
const STEALTH_INIT = (major: string) => `(() => {
  const def = (o, k, get) => { try { Object.defineProperty(o, k, { get, configurable: true }); } catch {} };
  def(Navigator.prototype, "webdriver", () => false);
  def(Navigator.prototype, "languages", () => ["en-US", "en"]);
  def(Navigator.prototype, "platform", () => "Win32");
  def(Navigator.prototype, "vendor", () => "Google Inc.");
  def(Navigator.prototype, "hardwareConcurrency", () => 8);
  def(Navigator.prototype, "deviceMemory", () => 8);
  const brands = [{ brand: "Google Chrome", version: "${major}" }, { brand: "Chromium", version: "${major}" }, { brand: "Not_A Brand", version: "24" }];
  const uad = { brands, mobile: false, platform: "Windows",
    getHighEntropyValues: async () => ({ brands, mobile: false, platform: "Windows", platformVersion: "15.0.0", architecture: "x86", bitness: "64", model: "", uaFullVersion: "${major}.0.0.0", fullVersionList: brands }),
    toJSON() { return { brands, mobile: false, platform: "Windows" }; } };
  def(Navigator.prototype, "userAgentData", () => uad);
  // A real Chrome has PDF viewer plugins and window.chrome.
  const fakePlugins = ["PDF Viewer", "Chrome PDF Viewer", "Chromium PDF Viewer", "Microsoft Edge PDF Viewer", "WebKit built-in PDF"]
    .map(name => ({ name, filename: "internal-pdf-viewer", description: "Portable Document Format", length: 1 }));
  def(Navigator.prototype, "plugins", () => Object.assign(fakePlugins.slice(), { item: i => fakePlugins[i], namedItem: n => fakePlugins.find(p => p.name === n) || null, refresh() {} }));
  if (!window.chrome) window.chrome = { runtime: {}, app: { isInstalled: false }, csi() {}, loadTimes() {} };
  const q = window.navigator.permissions && window.navigator.permissions.query;
  if (q) window.navigator.permissions.query = p => p && p.name === "notifications" ? Promise.resolve({ state: Notification.permission, onchange: null }) : q.call(window.navigator.permissions, p);
  // WebGL: report a real GPU instead of SwiftShader.
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!C) continue;
    const gp = C.prototype.getParameter;
    C.prototype.getParameter = function (x) {
      if (x === 37445) return "Google Inc. (Intel)";
      if (x === 37446) return "ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)";
      return gp.call(this, x);
    };
  }
  def(window, "outerWidth", () => window.innerWidth);
  def(window, "outerHeight", () => window.innerHeight + 85);
})();`;

/**
 * Runs `fn` with a fresh page in an isolated context. Requests to hosts outside `allowedHosts`
 * are aborted (only https, plus about:/data: for local content). The whole call is limited to
 * `timeoutMs`; cancelling the signal closes the context at once.
 */
export async function withBrowserPage<T>(opts: { allowedHosts: string[]; timeoutMs?: number; signal: AbortSignal; label: string; stealth?: Stealth }, fn: (s: BrowserSession) => Promise<T>): Promise<T> {
  await acquire(opts.signal);
  let context: BrowserContext | undefined;
  const timeoutMs = opts.timeoutMs ?? config.cmaBuilder.browserTimeoutMs;
  let timer: NodeJS.Timeout | undefined;
  const blocked: string[] = [];
  const onAbort = () => void context?.close().catch(() => {});
  try {
    const st = opts.stealth;
    const b = await getBrowser(st ? "stealth" : "plain");
    const chrome = st ? chromeUA(b.version()) : undefined;
    context = await b.newContext({
      acceptDownloads: false,
      javaScriptEnabled: true,
      serviceWorkers: "block",
      viewport: st ? { width: 1536, height: 864 } : { width: 1366, height: 900 },
      // CMA/MRED: the real headless Chromium UA, no disguise. Stealth (Zillow): desktop Chrome on Windows.
      userAgent: chrome?.ua,
      ...(st
        ? {
            locale: "en-US",
            timezoneId: st.timezoneId ?? "America/Chicago",
            deviceScaleFactor: 1.25,
            colorScheme: "light" as const,
            proxy: st.proxy,
            extraHTTPHeaders: {
              "Accept-Language": "en-US,en;q=0.9",
              "sec-ch-ua": `"Google Chrome";v="${chrome!.major}", "Chromium";v="${chrome!.major}", "Not_A Brand";v="24"`,
              "sec-ch-ua-mobile": "?0",
              "sec-ch-ua-platform": '"Windows"',
            },
          }
        : {}),
    });
    if (st) await context.addInitScript(STEALTH_INIT(chrome!.major));
    openContexts.add(context);
    context.setDefaultTimeout(Math.min(30_000, timeoutMs));
    context.setDefaultNavigationTimeout(Math.min(45_000, timeoutMs));
    await context.route("**/*", route => {
      const url = route.request().url();
      let ok = false;
      try {
        const u = new URL(url);
        ok = u.protocol === "data:" || u.protocol === "about:" || (u.protocol === "https:" && hostAllowed(u.hostname, opts.allowedHosts));
      } catch {
        ok = false;
      }
      // Stealth pages: skip pictures, video and fonts (residential proxies bill per GB).
      if (ok && opts.stealth && ["image", "media", "font"].includes(route.request().resourceType())) return route.abort("blockedbyclient");
      if (ok) return route.continue();
      if (blocked.length < 50) blocked.push(url.slice(0, 120));
      return route.abort("blockedbyclient");
    });
    let pages = 0;
    context.on("page", p => {
      // Our own page is the first one; pop-ups and new tabs are closed straight away.
      if (++pages > 1) void p.close().catch(() => {});
    });
    opts.signal.addEventListener("abort", onAbort, { once: true });
    const page = await context.newPage();
    page.on("dialog", d => void d.dismiss().catch(() => {}));
    const run = fn({ page, context, blocked });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProviderError(`${opts.label}: timed out after ${Math.round(timeoutMs / 1000)} s`, { retryable: true, agentMessage: "The data source took too long to answer." })), timeoutMs);
    });
    return await Promise.race([run, timeout]);
  } catch (e) {
    if (opts.signal.aborted) throw new CancelledError();
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    opts.signal.removeEventListener("abort", onAbort);
    if (context) {
      openContexts.delete(context);
      await context.close().catch(err => logger.warn("cma browser: context close failed", { error: String(err) }));
    }
    release();
  }
}

/** Signs of a bot wall. The CMA sources stop and say so; the Zillow check retries with a fresh context/proxy session. */
export async function detectBlock(page: Page): Promise<string | null> {
  const frames = page.frames().map(f => f.url());
  if (frames.some(u => /recaptcha|hcaptcha|turnstile|captcha|arkoselabs|perimeterx|px-captcha/i.test(u))) return "CAPTCHA";
  const text = ((await page.textContent("body").catch(() => "")) ?? "").slice(0, 20_000).toLowerCase();
  if (/verify you are (a )?human|are you a robot|unusual traffic|access denied|press (and|&) hold|captcha/.test(text)) return "bot check";
  if (/new device|verify this device|device verification|too many devices/.test(text)) return "device verification";
  return null;
}
