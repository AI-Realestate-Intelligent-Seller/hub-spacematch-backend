// Kohda (kohda/, a FastAPI + LangGraph service): the assistant running outside this backend. These routes stay the
// app's only door: requireAuth checks the person here, then the request goes to Kohda with the shared service key,
// who the person is, and their own sign-in headers so Kohda's calls back to /api/v1 run as them.
import type { Request, Response as ExpressResponse } from "express";
import { config } from "../../config/index.js";
import { HttpError } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { cleanLanguages } from "../../shared/languages.js";
import { findUserById } from "../users/user.repository.js";

const FORWARD = ["cookie", "authorization", "x-spacematch-client"];
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export const kohdaEnabled = () => Boolean(config.kohda.url && config.kohda.serviceKey);

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Where a question comes from: what knowledge and memory Kohda may use (kohda/src/kohda/rag/access.py). A Slack
 *  channel's answer can be read by others, so it gets no private knowledge or memory. */
export type KohdaChannel = "web" | "slack_dm" | "slack_channel" | "coding";
type Who = { user: { id: string; name: string; email: string; role: string }; forward: Record<string, string>; channel?: KohdaChannel };

function whoOf(req: Request): Who {
  const forward: Record<string, string> = {};
  for (const name of FORWARD) {
    const value = req.headers[name];
    if (typeof value === "string" && value) forward[name] = value;
  }
  return { user: req.user!, forward, channel: "web" };
}

/** Languages they chose in Settings (main first), for Kohda to talk in. A failed lookup just means English. */
async function languagesOf(userId: string): Promise<string[]> {
  try {
    return cleanLanguages((await findUserById(userId))?.preferredLanguages);
  } catch (error) {
    logger.warn("kohda: couldn't read preferred languages", { error: String(error) });
    return cleanLanguages([]);
  }
}

async function send(req: Request | Who, method: Method, path: string, body: unknown, accept: string, timeoutMs: number): Promise<Response> {
  const { user, forward, channel } = "headers" in req ? whoOf(req) : req;
  const languages = await languagesOf(user.id);
  try {
    return await fetch(`${config.kohda.url}${path}`, {
      method,
      headers: {
        Accept: accept,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        "X-Kohda-Key": config.kohda.serviceKey!,
        "X-Kohda-User": b64({ id: user.id, name: user.name, email: user.email, role: user.role, languages }),
        "X-Kohda-Forward": b64(forward),
        "X-Kohda-Channel": channel ?? "web",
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

export type KohdaEvent = { type: "start" } | { type: "text"; text: string } | { type: "steps"; steps: string[] } | { type: "done"; thread: unknown }
  | { type: "error"; status: number; error: { code?: string; message?: string } };

/**
 * Kohda for someone outside a browser request (Slack): `forward` carries the sign-in their lookups run with.
 * With `onEvent` the answer streams (steps as they happen); the finished thread is returned either way.
 */
export async function kohdaAs<T = unknown>(who: Who, method: Method, path: string, body?: unknown, onEvent?: (e: KohdaEvent) => void): Promise<T> {
  if (!onEvent) return read<T>(await send(who, method, path, body, "application/json", 285_000));
  const upstream = await send(who, method, path, body, "text/event-stream", 285_000);
  if (!upstream.ok || !upstream.body || !upstream.headers.get("content-type")?.includes("text/event-stream")) return read<T>(upstream);
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of upstream.body) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    const events = buffer.split("\n\n");
    buffer = events.pop()!;
    for (const raw of events) {
      if (!raw.startsWith("data: ")) continue; // ": waiting" keeps the connection open
      const event = JSON.parse(raw.slice(6)) as KohdaEvent;
      if (event.type === "done") return event.thread as T;
      if (event.type === "error") throw new HttpError(event.status, event.error.code ?? "kohda_failed", event.error.message ?? "Kohda couldn't answer just now.");
      onEvent(event);
    }
  }
  throw new HttpError(502, "kohda_cut_off", "Kohda's answer was cut off. Try again in a minute.");
}

/**
 * A quick, optional lookup (Coding desk hints): a few seconds at most, and null on any problem, so the caller simply
 * goes on without it.
 */
export async function kohdaQuick<T = unknown>(who: Who, method: Method, path: string, body: unknown, timeoutMs = 6000): Promise<T | null> {
  if (!kohdaEnabled()) return null;
  try {
    const res = await send(who, method, path, body, "application/json", timeoutMs);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}
