import { z } from "zod";
import { getDb } from "../../db/client.js";
import { logger } from "../../utils/logger.js";

type Provider = "openai" | "anthropic";
// Approximate standard token rates per million, matching the admin pricing cards.
// Unknown models still contribute token counts. Tool fees and cache pricing are excluded.
const rates = new Map<string, [number, number]>([
  ["gpt-5.5", [5, 30]], ["gpt-5.4-mini", [0.75, 4.5]],
  ["claude-opus-5-5", [4, 20]], ["claude-sonnet-5-5", [2, 10]],
  ["claude-haiku-4-5", [1, 5]],
]);
const count = z.number().int().nonnegative();
const usage = z.union([
  z.object({ input_tokens: count, output_tokens: count }),
  z.object({ prompt_tokens: count, completion_tokens: count })
    .transform(u => ({ input_tokens: u.prompt_tokens, output_tokens: u.completion_tokens })),
]);

export function measure(model: string, raw: unknown) {
  const parsed = usage.safeParse(raw);
  if (!parsed.success) return null;
  const { input_tokens: input, output_tokens: output } = parsed.data;
  const rate = rates.get(model.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, ""));
  return { input, output, usd: rate ? (input * rate[0] + output * rate[1]) / 1e6 : null };
}

export async function recordUsage(provider: Provider, model: string, raw: unknown) {
  const m = measure(model, raw);
  if (!m) return;
  try {
    await getDb()`INSERT INTO ai_usage (provider, model, input_tokens, output_tokens, estimated_usd)
      VALUES (${provider}, ${model}, ${m.input}, ${m.output}, ${m.usd})`;
  } catch {
    logger.warn("AI usage could not be recorded", { provider });
  }
}

export async function monthlyUsage(provider: Provider, since: Date) {
  const [row] = await getDb()`SELECT sum(input_tokens + output_tokens) AS tokens,
    sum(estimated_usd) AS usd, count(*) FILTER (WHERE estimated_usd IS NULL) AS unpriced
    FROM ai_usage WHERE provider = ${provider} AND recorded_at >= ${since}`;
  return { tokens: Number(row?.tokens), usd: row?.usd == null ? null : Number(row.usd), partial: Number(row?.unpriced) > 0 };
}

// Ignore locally generated placeholders, including openssl rand -hex values.
export function reportingKey(value?: string) {
  const key = value?.trim();
  return key?.startsWith("sk-") ? key : undefined;
}

export async function spending(provider: Provider, since: Date, key: string | undefined,
  read: (key: string, since: Date) => Promise<{ costUsd: number }>, local = monthlyUsage) {
  const admin = reportingKey(key);
  if (admin) {
    try {
      const { costUsd } = await read(admin, since);
      if (Number.isFinite(costUsd)) return { label: "Organization this month", value: costUsd.toLocaleString("en-US", { style: "currency", currency: "USD" }), sub: "Provider report · reporting may be delayed" };
    } catch { /* Keep local reporting available during provider outages. */ }
  }
  const label = "Backend this month";
  const note = admin ? "Organization report unavailable. " : "";
  try {
    const { tokens, usd, partial } = await local(provider, since);
    const value = tokens ? tokens.toLocaleString("en-US") + " tokens" : "No tokens recorded";
    const estimate = usd == null ? "" : "Estimated $" + usd.toFixed(4) + (partial ? " for priced models" : "") + ". ";
    return { label, value, sub: note + estimate + "Recorded usage only. Excludes Kohda, tools and cache pricing." };
  } catch {
    return { label, error: note + "Local usage unavailable." };
  }
}
