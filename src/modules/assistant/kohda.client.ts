// Kohda (kohda/, a FastAPI + LangGraph service): the assistant running outside this backend. These routes stay the
// app's only door: requireAuth checks the person here, then the request goes to Kohda with the shared service key,
// who the person is, and their own sign-in headers so Kohda's calls back to /api/v1 run as them.
import type { Request, Response as ExpressResponse } from "express";
import { config } from "../../config/index.js";
import { HttpError } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";

const FORWARD = ["cookie", "authorization", "x-spacematch-client"];
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export const kohdaEnabled = () => Boolean(config.kohda.url && config.kohda.serviceKey);

type Method = "GET" | "POST" | "PUT" | "DELETE";

async function send(req: Request, method: Method, path: string, body: unknown, accept: string, timeoutMs: number): Promise<Response> {
  const user = req.user!;
  const forward: Record<string, string> = {};
  for (const name of FORWARD) {
    const value = req.headers[name];
    if (typeof value === "string" && value) forward[name] = value;
  }
  try {
    return await fetch(`${config.kohda.url}${path}`, {
      method,
      headers: {
        Accept: accept,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        "X-Kohda-Key": config.kohda.serviceKey!,
        "X-Kohda-User": b64({ id: user.id, name: user.name, email: user.email, role: user.role }),
        "X-Kohda-Forward": b64(forward),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new HttpError(timedOut ? 504 : 502, "kohda_unreachable", timedOut ? "Kohda took too long to answer. Try again." : "Kohda isn't reachable right now. Try again in a minute.");
  }
}

async function read<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; details?: unknown } } | null;
  if (!res.ok) {
    const err = data?.error;
    // A 401 from Kohda means the service key doesn't match: a setup problem, not the person's sign-in.
    if (res.status === 401) throw new HttpError(502, "kohda_misconfigured", "Kohda refused the backend (check KOHDA_SERVICE_KEY on both sides).");
    throw new HttpError(res.status, err?.code ?? "kohda_failed", err?.message ?? "Kohda couldn't answer just now. Try again.", err?.details);
  }
  return data as T;
}

// A question can take several model calls and Hub lookups.
export async function kohda<T = unknown>(req: Request, method: Method, path: string, body?: unknown): Promise<T> {
  return read<T>(await send(req, method, path, body, "application/json", 170_000));
}

/**
 * Ask/confirm, answered as Kohda writes it when the page asks for it (Accept: text/event-stream): its events are passed
 * straight on. Anything else (an error before it starts, a Kohda that doesn't stream) is the usual JSON.
 */
export async function kohdaAnswer(req: Request, res: ExpressResponse, path: string, body?: unknown): Promise<void> {
  if (!req.headers.accept?.includes("text/event-stream")) return void res.json(await kohda(req, "POST", path, body));
  const upstream = await send(req, "POST", path, body, "text/event-stream", 285_000);
  if (!upstream.ok || !upstream.body || !upstream.headers.get("content-type")?.includes("text/event-stream")) {
    return void res.json(await read(upstream));
  }
  res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  try {
    for await (const chunk of upstream.body) {
      if (res.destroyed) return; // the page closed; Kohda still finishes the answer
      res.write(chunk);
    }
  } catch (error) {
    logger.warn("Kohda's answer was cut off", { error: String(error) });
    if (!res.destroyed) res.write(`data: ${JSON.stringify({ type: "error", status: 502, error: { code: "kohda_unreachable", message: "The answer was cut off. Reopen the chat in a minute to see it." } })}\n\n`);
  }
  if (!res.destroyed) res.end();
}
