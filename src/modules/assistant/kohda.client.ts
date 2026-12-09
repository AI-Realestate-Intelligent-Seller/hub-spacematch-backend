// Kohda (kohda/, a FastAPI + LangGraph service): the assistant running outside this backend. These routes stay the
// app's only door: requireAuth checks the person here, then the request goes to Kohda with the shared service key,
// who the person is, and their own sign-in headers so Kohda's calls back to /api/v1 run as them.
import type { Request } from "express";
import { config } from "../../config/index.js";
import { HttpError } from "../../utils/http-error.js";

const FORWARD = ["cookie", "authorization", "x-spacematch-client"];
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export const kohdaEnabled = () => Boolean(config.kohda.url && config.kohda.serviceKey);

export async function kohda<T = unknown>(req: Request, method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
  const user = req.user!;
  const forward: Record<string, string> = {};
  for (const name of FORWARD) {
    const value = req.headers[name];
    if (typeof value === "string" && value) forward[name] = value;
  }
  let res: Response;
  try {
    res = await fetch(`${config.kohda.url}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        "X-Kohda-Key": config.kohda.serviceKey!,
        "X-Kohda-User": b64({ id: user.id, name: user.name, email: user.email, role: user.role }),
        "X-Kohda-Forward": b64(forward),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // A question can take several model calls and Hub lookups.
      signal: AbortSignal.timeout(170_000),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new HttpError(timedOut ? 504 : 502, "kohda_unreachable", timedOut ? "Kohda took too long to answer. Try again." : "Kohda isn't reachable right now. Try again in a minute.");
  }
  const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; details?: unknown } } | null;
  if (!res.ok) {
    const err = data?.error;
    // A 401 from Kohda means the service key doesn't match: a setup problem, not the person's sign-in.
    if (res.status === 401) throw new HttpError(502, "kohda_misconfigured", "Kohda refused the backend (check KOHDA_SERVICE_KEY on both sides).");
    throw new HttpError(res.status, err?.code ?? "kohda_failed", err?.message ?? "Kohda couldn't answer just now. Try again.", err?.details);
  }
  return data as T;
}
