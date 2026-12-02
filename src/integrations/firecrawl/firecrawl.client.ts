// Firecrawl (https://firecrawl.dev): fetches a public web page on Firecrawl's own servers, through their
// proxies and anti-bot handling, and returns it as markdown + raw HTML. No browser runs here, so it can be
// called from the API or the worker. Ported from scraper/firecrawl_scraper.py (same options, same errors).
//
// Billing: every call uses Firecrawl credits ("stealth"/"auto" cost more than "basic"). Keep volume low.
import { config } from "../../config/index.js";

export type FirecrawlProxy = "basic" | "stealth" | "auto";

export type ScrapeOptions = {
  proxy?: FirecrawlProxy;
  /** Strip nav/footer boilerplate from the markdown (raw HTML is always the whole page). */
  onlyMainContent?: boolean;
  /** Extra ms to wait after load for JS-rendered content. */
  waitFor?: number;
  timeoutMs?: number;
  /** ms of Firecrawl cache we accept (0 = always fetch fresh). */
  maxAge?: number;
  signal?: AbortSignal;
};

export type ScrapeResult = {
  /** Final URL after redirects. */
  url: string;
  statusCode?: number;
  title?: string;
  markdown: string;
  rawHtml: string;
  links: string[];
  /** Credits Firecrawl charged for this page, and the proxy it used ("basic" = 1 credit). */
  creditsUsed?: number;
  proxyUsed?: string;
};

/** A Firecrawl failure the caller can explain. `retryable` = worth another try later. */
export class FirecrawlError extends Error {
  readonly status?: number;
  readonly retryable: boolean;
  constructor(message: string, opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = "FirecrawlError";
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
  }
}

export const firecrawlConfigured = () => !!config.firecrawl.apiKey;

const MESSAGES: Record<number, string> = {
  401: "Firecrawl refused the API key (check FIRECRAWL_API_KEY).",
  402: "Firecrawl account is out of credits or needs a paid plan.",
  403: "Firecrawl doesn't support this website.",
  408: "Firecrawl timed out loading the page.",
  429: "Firecrawl rate limit reached. Try again in a minute.",
};

export async function scrape(url: string, opts: ScrapeOptions = {}): Promise<ScrapeResult> {
  const { apiKey, apiUrl } = config.firecrawl;
  if (!apiKey) throw new FirecrawlError("Firecrawl isn't set up (FIRECRAWL_API_KEY is empty).");
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const body = {
    url,
    formats: ["markdown", "rawHtml", "links"],
    onlyMainContent: opts.onlyMainContent ?? true,
    timeout: timeoutMs,
    maxAge: opts.maxAge ?? 0,
    ...(opts.proxy ? { proxy: opts.proxy } : {}),
    ...(opts.waitFor ? { waitFor: opts.waitFor } : {}),
  };
  // Firecrawl's own timeout plus headroom for the round trip.
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs + 30_000), ...(opts.signal ? [opts.signal] : [])]);
  let res: Response;
  try {
    res = await fetch(`${apiUrl}/v2/scrape`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    throw new FirecrawlError(`Couldn't reach Firecrawl: ${e instanceof Error ? e.message : String(e)}`, { retryable: true });
  }
  const json = (await res.json().catch(() => null)) as { success?: boolean; error?: string; data?: FirecrawlData } | null;
  if (!res.ok || !json?.success || !json.data) {
    const known = MESSAGES[res.status];
    const detail = json?.error ? ` ${String(json.error).slice(0, 200)}` : "";
    throw new FirecrawlError(known ?? `Firecrawl error (HTTP ${res.status}).${detail}`, {
      status: res.status,
      retryable: res.status === 408 || res.status === 429 || res.status >= 500,
    });
  }
  const d = json.data;
  const meta = d.metadata ?? {};
  const statusCode = typeof meta.statusCode === "number" ? meta.statusCode : undefined;
  if (meta.error || (statusCode && statusCode >= 400)) {
    throw new FirecrawlError(`The page answered with ${meta.error ?? `HTTP ${statusCode}`}.`, { status: statusCode, retryable: (statusCode ?? 0) >= 500 });
  }
  return {
    url: String(meta.url ?? meta.sourceURL ?? url),
    statusCode,
    title: typeof meta.title === "string" ? meta.title : undefined,
    markdown: d.markdown ?? "",
    rawHtml: d.rawHtml ?? "",
    links: (d.links ?? []).filter((l): l is string => typeof l === "string"),
    ...(typeof meta.creditsUsed === "number" ? { creditsUsed: meta.creditsUsed } : {}),
    ...(typeof meta.proxyUsed === "string" ? { proxyUsed: meta.proxyUsed } : {}),
  };
}

type FirecrawlData = {
  markdown?: string;
  rawHtml?: string;
  links?: unknown[];
  metadata?: { url?: string; sourceURL?: string; statusCode?: number; title?: unknown; error?: string; creditsUsed?: number; proxyUsed?: string };
};

export type SearchResult = { url: string; title?: string; description?: string };

/** Web search through Firecrawl (results only, no page fetches): about 2 credits for up to 10 results. */
export async function search(query: string, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<{ results: SearchResult[]; creditsUsed?: number }> {
  const { apiKey, apiUrl } = config.firecrawl;
  if (!apiKey) throw new FirecrawlError("Firecrawl isn't set up (FIRECRAWL_API_KEY is empty).");
  const signal = AbortSignal.any([AbortSignal.timeout(60_000), ...(opts.signal ? [opts.signal] : [])]);
  let res: Response;
  try {
    res = await fetch(`${apiUrl}/v2/search`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: query.slice(0, 400), limit: Math.min(10, Math.max(1, opts.limit ?? 10)) }),
      signal,
    });
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    throw new FirecrawlError(`Couldn't reach Firecrawl: ${e instanceof Error ? e.message : String(e)}`, { retryable: true });
  }
  const json = (await res.json().catch(() => null)) as { success?: boolean; error?: string; creditsUsed?: number; data?: { web?: SearchResult[] } | SearchResult[] } | null;
  if (!res.ok || !json?.success) {
    throw new FirecrawlError(MESSAGES[res.status] ?? `Firecrawl search error (HTTP ${res.status}).`, { status: res.status, retryable: res.status === 429 || res.status >= 500 });
  }
  const rows = Array.isArray(json.data) ? json.data : (json.data?.web ?? []);
  return {
    results: rows.filter(r => typeof r?.url === "string").map(r => ({ url: r.url, title: typeof r.title === "string" ? r.title : undefined, description: typeof r.description === "string" ? r.description : undefined })),
    ...(typeof json.creditsUsed === "number" ? { creditsUsed: json.creditsUsed } : {}),
  };
}
