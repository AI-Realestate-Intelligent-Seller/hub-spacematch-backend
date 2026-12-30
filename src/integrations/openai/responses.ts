import { recordUsage } from "../../modules/api-keys/usage.service.js";
// OpenAI Responses API (https://platform.openai.com/docs/api-reference/responses), called with fetch so no SDK
// is needed. Used by the listing plan (web research + structured write-up).
//
// Long jobs use background mode: the request returns at once with an id, and we poll until it finishes. That
// avoids Node's 5-minute wait for response headers on a long, non-streamed answer.
import { z } from "zod";
import { config } from "../../config/index.js";

const API = "https://api.openai.com/v1/responses";

export type ResponseRequest = {
  model: string;
  instructions: string;
  /** The question, or message items when it comes with files or images. */
  input: string | object[];
  /** e.g. [{ type: "web_search", user_location: {...} }] */
  tools?: object[];
  reasoning?: "minimal" | "low" | "medium" | "high";
  maxOutputTokens?: number;
  /** Strict JSON output: the answer must match this JSON Schema. */
  jsonSchema?: { name: string; schema: object };
  /** Run in background mode and poll (for answers that can take minutes). */
  background?: boolean;
  signal?: AbortSignal;
};

export type ResponseResult = { text: string; status: string; incompleteReason?: string; refusal?: string };

const Out = z.object({
  id: z.string(),
  usage: z.unknown().optional(),
  model: z.string().optional(),
  status: z.string(),
  incomplete_details: z.object({ reason: z.string().optional() }).nullable().optional(),
  error: z.object({ message: z.string().optional() }).nullable().optional(),
  output: z
    .array(
      z.object({
        type: z.string(),
        content: z.array(z.object({ type: z.string(), text: z.string().optional(), refusal: z.string().optional() })).optional(),
      }),
    )
    .optional(),
});
type Out = z.infer<typeof Out>;

function key() {
  const k = config.openai.apiKey;
  if (!k) throw new Error("The OpenAI key isn't set (OPENAI_KEY or OPENAI_API_KEY).");
  return k;
}

async function call(url: string, init: RequestInit): Promise<Out> {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${key()}`, "Content-Type": "application/json" } });
  const body = await res.text();
  if (!res.ok) throw new Error(`OpenAI request failed (HTTP ${res.status}): ${body.slice(0, 300)}`);
  return Out.parse(JSON.parse(body));
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

/** One Responses API call; returns the answer's text (JSON text when jsonSchema is set). */
export async function respond(req: ResponseRequest): Promise<ResponseResult> {
  const body = {
    model: req.model,
    instructions: req.instructions,
    input: req.input,
    ...(req.tools ? { tools: req.tools } : {}),
    ...(req.reasoning ? { reasoning: { effort: req.reasoning } } : {}),
    ...(req.maxOutputTokens ? { max_output_tokens: req.maxOutputTokens } : {}),
    ...(req.jsonSchema ? { text: { format: { type: "json_schema", name: req.jsonSchema.name, strict: true, schema: req.jsonSchema.schema } } } : {}),
    ...(req.background ? { background: true, store: true } : { store: false }),
  };
  let r = await call(API, { method: "POST", body: JSON.stringify(body), signal: req.signal });
  // Background mode: poll until it leaves queued / in_progress (capped at 15 minutes).
  const deadline = Date.now() + 15 * 60_000;
  while (r.status === "queued" || r.status === "in_progress") {
    if (Date.now() > deadline) throw new Error("OpenAI took longer than 15 minutes.");
    await sleep(3000, req.signal);
    r = await call(`${API}/${r.id}`, { method: "GET", signal: req.signal });
  }
  await recordUsage("openai", r.model ?? req.model, r.usage);
  if (r.status === "failed") throw new Error(`OpenAI failed: ${r.error?.message ?? "unknown error"}`);
  const parts = (r.output ?? []).filter(o => o.type === "message").flatMap(o => o.content ?? []);
  return {
    text: parts.map(p => (p.type === "output_text" ? (p.text ?? "") : "")).join(""),
    status: r.status,
    incompleteReason: r.incomplete_details?.reason,
    refusal: parts.find(p => p.type === "refusal")?.refusal,
  };
}

/**
 * Zod schema → JSON Schema in the shape OpenAI's strict mode needs: every object lists all its keys as required
 * and allows no extra keys.
 */
export function strictJsonSchema(schema: z.ZodType): object {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    if (n.type === "object" && n.properties && typeof n.properties === "object") {
      n.required = Object.keys(n.properties);
      n.additionalProperties = false;
    }
    for (const v of Object.values(n)) walk(v);
  };
  walk(json);
  return json;
}
