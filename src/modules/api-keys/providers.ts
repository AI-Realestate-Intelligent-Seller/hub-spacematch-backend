// The five AI services on Admin › Settings › API keys: what each powers, its prices, where to pay, and the readers for
// the numbers a provider lets us see. Prices and links were checked on CHECKED_ON; payment always happens on the
// provider's own billing page (no provider sells credits through an API).
//
//   ElevenLabs  GET https://api.elevenlabs.io/v1/user/subscription (xi-api-key)        → characters used / limit
//   OpenAI      GET https://api.openai.com/v1/organization/costs (Bearer admin key)    → USD spent, daily buckets
//   Anthropic   Usage and Cost Analytics API (@anthropic-ai/sdk, admin key)            → cents spent, 4-24 h behind
//   Gemini, Voyage: nothing readable (Voyage spend comes from Kohda's own count).

export const CHECKED_ON = "2026-12-16";
const TIMEOUT_MS = 5_000;

export type Plan = { name: string; price: string; detail?: string };
export type ProviderFacts = {
  id: "anthropic" | "openai" | "gemini" | "voyage" | "elevenlabs";
  name: string;
  powers: string[];
  billingUrl: string;
  adminKeyUrl?: string;
  billingNote: string;
  plans: Plan[];
  checkedOn: string;
};

export const PROVIDERS: ProviderFacts[] = [
  {
    id: "anthropic", name: "Anthropic (Claude)", checkedOn: CHECKED_ON,
    powers: ["Kohda assistant", "Coding desk", "Reel edit planner", "Voice fill parsing"],
    billingUrl: "https://platform.claude.com/settings/billing",
    adminKeyUrl: "https://platform.claude.com/settings/admin-keys",
    billingNote: "Prepaid credits bought in the Claude Console; turn on auto-reload there so features never stop.",
    plans: [
      { name: "Claude Opus 5.5", price: "$4 in / $20 out", detail: "per 1M tokens · Kohda, Coding desk" },
      { name: "Claude Sonnet 5.5", price: "$2 in / $10 out", detail: "per 1M tokens" },
      { name: "Claude Haiku 5.5", price: "$0.10 in / $0.50 out", detail: "per 1M tokens (prompts up to 100K)" },
      { name: "Web search", price: "$10", detail: "per 1,000 searches (Kohda)" },
    ],
  },
  {
    id: "openai", name: "OpenAI", checkedOn: CHECKED_ON,
    powers: ["Listing marketing plans", "Image edits (first choice)", "Reel planner (when set)"],
    billingUrl: "https://platform.openai.com/settings/organization/billing/overview",
    adminKeyUrl: "https://platform.openai.com/settings/organization/admin-keys",
    billingNote: "Prepaid credits bought in the OpenAI dashboard; auto-recharge can be turned on there.",
    plans: [
      { name: "gpt-5.5", price: "$5 in / $30 out", detail: "per 1M tokens · listing plans" },
      { name: "gpt-5.4-mini", price: "$0.75 in / $4.50 out", detail: "per 1M tokens · plan research, reel planner" },
      { name: "gpt-image-2", price: "$8 in / $30 out", detail: "per 1M image tokens · image edits" },
    ],
  },
  {
    id: "gemini", name: "Google Gemini", checkedOn: CHECKED_ON,
    powers: ["Voice fill", "Image edits (backup)"],
    billingUrl: "https://aistudio.google.com/api-keys",
    billingNote: "Billing is set up on the API keys page in Google AI Studio (prepaid or pay as you go). Google gives no usage API for this key.",
    plans: [
      { name: "Gemini 3.5 Flash-Lite", price: "$0.30 in / $2.50 out", detail: "per 1M tokens · free tier available · voice fill" },
      { name: "Gemini 2.5 Flash Image", price: "$0.039", detail: "per image · no free tier · shuts down 2027-03-15" },
      { name: "Gemini 3 Pro Image", price: "$0.134", detail: "per 1K/2K image · no free tier" },
    ],
  },
  {
    id: "voyage", name: "Voyage AI", checkedOn: CHECKED_ON,
    powers: ["Kohda knowledge search (embeddings, reranking)"],
    billingUrl: "https://dashboard.voyageai.com/",
    billingNote: "Usage-based. Without a payment method the account is held to 3 requests and 10K tokens a minute; adding a card lifts that.",
    plans: [
      { name: "voyage-4", price: "$0.06", detail: "per 1M tokens · first 200M tokens free per account" },
      { name: "voyage-4-lite", price: "$0.02", detail: "per 1M tokens · first 200M free" },
      { name: "voyage-4-large", price: "$0.12", detail: "per 1M tokens · first 200M free" },
      { name: "rerank-2.5", price: "$0.05", detail: "per 1M tokens" },
    ],
  },
  {
    id: "elevenlabs", name: "ElevenLabs", checkedOn: CHECKED_ON,
    powers: ["Reel Studio voices and transcripts", "Voice fill transcription", "Kohda read-aloud"],
    billingUrl: "https://elevenlabs.io/app/subscription",
    billingNote: "Monthly plan with a character allowance; extra usage is billed at list price.",
    plans: [
      { name: "Free", price: "$0/mo", detail: "10K v4 / 20K Flash characters" },
      { name: "Starter", price: "$6/mo", detail: "75K v4 / 150K Flash characters · first month $1" },
      { name: "Creator", price: "$22/mo", detail: "275K v4 / 550K Flash characters · first month $11" },
      { name: "Pro", price: "$99/mo", detail: "1.24M v4 / 2.48M Flash characters" },
      { name: "Scale", price: "$299/mo", detail: "3.74M v4 / 7.48M Flash characters" },
      { name: "Business", price: "$990/mo", detail: "12.4M v4 / 24.8M Flash characters" },
      { name: "Extra usage", price: "$0.08 / $0.04", detail: "per 1K characters (v4 / Flash)" },
    ],
  },
];

/** Whether a key is set, and its last 4 characters: never the key itself. */
export function last4(key: string | undefined): { set: boolean; last4: string | null } {
  const k = key?.trim() ?? "";
  return k ? { set: true, last4: k.slice(-4) } : { set: false, last4: null };
}

/** The 1st of `now`'s month, 00:00 UTC. */
export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

async function getJson(fetchFn: typeof fetch, url: string, headers: Record<string, string>, who: string): Promise<any> {
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new Error(`Couldn't reach ${who} (${(error as Error).name}).`);
  }
  if (res.status === 401 || res.status === 403) throw new Error(`${who} refused the key (${res.status}).`);
  if (!res.ok) throw new Error(`${who} answered ${res.status}.`);
  return res.json();
}

export type ElevenLabsUsage = { plan: string; status: string | null; used: number; limit: number; percent: number | null; warn: boolean; resetsAt: string | null };

export async function readElevenLabs(key: string, fetchFn: typeof fetch = fetch): Promise<ElevenLabsUsage> {
  const d = await getJson(fetchFn, "https://api.elevenlabs.io/v1/user/subscription", { "xi-api-key": key }, "ElevenLabs");
  const used = Number(d.character_count ?? 0);
  const limit = Number(d.character_limit ?? 0);
  const percent = limit > 0 ? Math.round((used / limit) * 100) : null;
  return {
    plan: String(d.tier ?? "unknown"), status: d.status ?? null, used, limit, percent, warn: percent !== null && percent >= 80,
    resetsAt: d.next_character_count_reset_unix ? new Date(d.next_character_count_reset_unix * 1000).toISOString() : null,
  };
}

/** USD spent on the OpenAI organization since `since` (every page of daily buckets). */
export async function readOpenAiCost(adminKey: string, since: Date, fetchFn: typeof fetch = fetch): Promise<{ costUsd: number }> {
  let total = 0;
  let page: string | null = null;
  for (let i = 0; i < 10; i++) {
    const qs = new URLSearchParams({ start_time: String(Math.floor(since.getTime() / 1000)), bucket_width: "1d", limit: "31" });
    if (page) qs.set("page", page);
    let d: any;
    try {
      d = await getJson(fetchFn, `https://api.openai.com/v1/organization/costs?${qs}`, { Authorization: `Bearer ${adminKey}` }, "OpenAI");
    } catch (error) {
      const msg = (error as Error).message;
      throw new Error(msg.includes("refused") ? "OpenAI refused the admin key (OPENAI_ADMIN_KEY)." : msg);
    }
    for (const bucket of d.data ?? []) for (const r of bucket.results ?? []) total += Number(r.amount?.value ?? 0);
    if (!d.has_more || !d.next_page) break;
    page = d.next_page;
  }
  return { costUsd: Math.round(total * 100) / 100 };
}

/** USD spent on the Anthropic organization since `since`: one aggregated row from the cost analytics API. */
export async function readAnthropicCost(adminKey: string, since: Date): Promise<{ costUsd: number; refreshedAt: string | null }> {
  // The named export: Vercel's build reads `default` of a dynamic import as the whole module (not constructable).
  const { Anthropic } = await import("@anthropic-ai/sdk"); // loaded only when an admin key is set
  const client = new Anthropic({ apiKey: adminKey, timeout: TIMEOUT_MS, maxRetries: 0 });
  let cents = 0;
  let refreshedAt: string | null = null;
  try {
    const page = await client.beta.organization.analytics.cost.list({ starting_at: since.toISOString() });
    for await (const row of page) cents += Number(row.cost?.amount ?? 0);
    refreshedAt = (page as unknown as { data_refreshed_at?: string | null }).data_refreshed_at ?? null;
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      throw new Error("Anthropic refused the admin key (ANTHROPIC_ADMIN_KEY).");
    }
    throw new Error(`Couldn't read Anthropic spend: ${(error as Error).message}`);
  }
  return { costUsd: Math.round(cents) / 100, refreshedAt };
}
