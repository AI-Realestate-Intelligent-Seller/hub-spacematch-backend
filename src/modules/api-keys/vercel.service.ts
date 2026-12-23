import { z } from "zod";
import { providerVariables } from "../../config/env.js";

const input = z.object({
  provider: z.enum(["openai", "anthropic", "gemini", "elevenlabs"]),
  key: z.string().trim().min(12).max(2048).regex(/^[!-~]+$/),
}).strict();

type Writer = { token: string; project: string; team: string };
const failure = (status: number, message: string) => ({ status, body: { message } });

// Only server-selected endpoints and production variable names are allowed.
// Never forward provider or Vercel responses: they can contain credential material.
export async function saveProviderKey(raw: unknown, writer: Writer | null, request = fetch) {
  if (!writer) return failure(503, "Production key management is not configured.");
  const parsed = input.safeParse(raw);
  if (!parsed.success) return failure(400, "Choose a supported provider and enter a valid API key.");
  const { provider, key } = parsed.data;
  const checks: Record<typeof provider, [string, Record<string, string>]> = {
    openai: ["https://api.openai.com/v1/models", { Authorization: "Bearer " + key }],
    anthropic: ["https://api.anthropic.com/v1/models", { "x-api-key": key, "anthropic-version": "2023-06-01" }],
    gemini: ["https://generativelanguage.googleapis.com/v1beta/models", { "x-goog-api-key": key }],
    elevenlabs: ["https://api.elevenlabs.io/v1/user/subscription", { "xi-api-key": key }],
  };
  const [url, headers] = checks[provider];
  try {
    const check = await request(url, { headers, redirect: "error", signal: AbortSignal.timeout(5000) });
    await check.body?.cancel();
    if (!check.ok) return failure(422, "Provider verification failed. Check the key and its read permissions. Nothing was saved.");
  } catch {
    return failure(502, "Could not reach the provider. Nothing was saved.");
  }

  const variable = providerVariables[provider];
  const endpoint = new URL("https://api.vercel.com/v10/projects/" + encodeURIComponent(writer.project) + "/env");
  endpoint.searchParams.set("teamId", writer.team);
  endpoint.searchParams.set("upsert", "true");
  try {
    const response = await request(endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(7000),
      headers: { Authorization: "Bearer " + writer.token, "Content-Type": "application/json" },
      body: JSON.stringify({ key: variable, value: key, target: ["production"], type: "sensitive" }),
    });
    if (response.ok) {
      const data = await response.json();
      const created = Array.isArray(data.created) ? data.created[0] : data.created ?? data;
      if (!data.failed?.length && created.key === variable && created.type === "sensitive") {
        return { status: 200, body: { message: "Saved to Vercel. Redeploy the production backend to activate this key." } };
      }
    }
  } catch { /* An interrupted write may already have reached Vercel. */ }
  return failure(502, "Save unconfirmed. Check the production variable and token permissions in Vercel before retrying.");
}
