// Admin › Settings › API keys: one row per AI service. Each provider is read on its own (5 s each), so one that fails
// shows "couldn't read" on its row and the others still show. Results are kept 5 minutes (Refresh skips that).
import type { Request } from "express";
import { config } from "../../config/index.js";
import { kohda, kohdaEnabled } from "../assistant/kohda.client.js";
import { reportingKey, spending } from "./usage.service.js";
import { keyStatus, monthStart, PROVIDERS, readAnthropicCost, readElevenLabs, readOpenAiCost, type ProviderFacts } from "./providers.js";

export type Line = { label: string; value?: string; sub?: string; error?: string };
export type ProviderRow = ProviderFacts & {
  key: { set: boolean };
  keyWhere: string;
  adminKeySet?: boolean;
  lines: Line[];
  warn: string | null;
};
export type ApiKeysReport = { checkedAt: string; monthStart: string; providers: ProviderRow[] };

type KohdaKeys = {
  anthropic: { set: boolean; model: string; costUsd: number | null };
  voyage: { set: boolean; model: string; tokens: number; costUsd: number; enabled: boolean };
};

const CACHE_MS = 5 * 60_000;
let cached: { at: number; report: ApiKeysReport } | null = null;

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fail = (label: string, _error: unknown): Line => ({ label, error: "Provider usage unavailable." });

function withTimeout<T>(work: Promise<T>, ms = 5_000): Promise<T> {
  return Promise.race([work, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("took too long")), ms))]);
}

async function kohdaKeys(req: Request, days: number): Promise<KohdaKeys> {
  if (!kohdaEnabled()) throw new Error("Kohda isn't connected (KOHDA_URL / KOHDA_SERVICE_KEY).");
  return withTimeout(kohda<KohdaKeys>(req, "GET", `/admin/keys?days=${days}`));
}

export async function getApiKeys(req: Request, { fresh = false } = {}): Promise<ApiKeysReport> {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.report;
  const now = new Date();
  const since = monthStart(now);
  const k = config.apiKeys;
  const facts = Object.fromEntries(PROVIDERS.map(p => [p.id, p])) as Record<ProviderFacts["id"], ProviderFacts>;

  const [kohdaRes, eleven, openaiCost, anthropicCost] = await Promise.allSettled([
    kohdaKeys(req, now.getUTCDate()),
    k.elevenlabs?.trim() ? readElevenLabs(k.elevenlabs.trim()) : Promise.reject(new Error("no key")),
    spending("openai", since, k.openaiAdmin, readOpenAiCost),
    spending("anthropic", since, k.anthropicAdmin, readAnthropicCost),
  ]);
  const kd = kohdaRes.status === "fulfilled" ? kohdaRes.value : null;

  const missing = (row: Omit<ProviderRow, "warn">): ProviderRow => ({
    ...row, warn: row.key.set ? null : `No key set: ${row.powers.join(", ")} won't work.`,
  });

  const unavailable = { label: "Monthly usage", error: "Usage unavailable." };
  const openaiLines = [openaiCost.status === "fulfilled" ? openaiCost.value : unavailable];
  const anthropicLines: Line[] = [anthropicCost.status === "fulfilled" ? anthropicCost.value : unavailable];
  if (kd) {
    anthropicLines.push({ label: "Kohda this month", value: kd.anthropic.costUsd === null ? "—" : usd(kd.anthropic.costUsd),
      sub: `Counted by Kohda · ${kd.anthropic.model}` });
  } else anthropicLines.push(fail("Kohda this month", (kohdaRes as PromiseRejectedResult).reason));

  const elevenLines: Line[] = [];
  let elevenWarn: string | null = null;
  if (eleven.status === "fulfilled") {
    const e = eleven.value;
    elevenLines.push({ label: "Characters this period", value: `${e.used.toLocaleString("en-US")} of ${e.limit.toLocaleString("en-US")}${e.percent === null ? "" : ` (${e.percent}%)`}`,
      sub: `Plan: ${e.plan}${e.status ? ` · ${e.status}` : ""}${e.resetsAt ? ` · resets ${e.resetsAt.slice(0, 10)}` : ""}` });
    if (e.warn) elevenWarn = `${e.percent}% of this month's characters used.`;
  } else if (k.elevenlabs?.trim()) elevenLines.push(fail("Characters this period", eleven.reason));

  const voyageLines: Line[] = kd
    ? [{ label: "Kohda knowledge this month", value: usd(kd.voyage.costUsd),
        sub: `${kd.voyage.tokens.toLocaleString("en-US")} tokens · ${kd.voyage.model}${kd.voyage.enabled ? "" : " · knowledge search is off (RAG_ENABLED)"}` }]
    : [fail("Kohda knowledge this month", (kohdaRes as PromiseRejectedResult).reason)];

  const rows: ProviderRow[] = [
    missing({ ...facts.anthropic, key: keyStatus(k.anthropic), keyWhere: "Backend (Kohda has its own)", adminKeySet: !!reportingKey(k.anthropicAdmin), lines: anthropicLines }),
    missing({ ...facts.openai, key: keyStatus(k.openai), keyWhere: "Backend", adminKeySet: !!reportingKey(k.openaiAdmin), lines: openaiLines }),
    missing({ ...facts.gemini, key: keyStatus(k.gemini), keyWhere: "Backend",
      lines: [{ label: "Usage", sub: "Google doesn't share usage for this key: see AI Studio" }] }),
    kd ? missing({ ...facts.voyage, key: { set: kd.voyage.set }, keyWhere: "Kohda", lines: voyageLines })
      : { ...facts.voyage, key: { set: false }, keyWhere: "Kohda", lines: voyageLines, warn: null },
    (row => ({ ...row, warn: row.warn ?? elevenWarn }))(missing({ ...facts.elevenlabs, key: keyStatus(k.elevenlabs), keyWhere: "Backend", lines: elevenLines })),
  ];

  const report = { checkedAt: now.toISOString(), monthStart: since.toISOString(), providers: rows };
  cached = { at: Date.now(), report };
  return report;
}
