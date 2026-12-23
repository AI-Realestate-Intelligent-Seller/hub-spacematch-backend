import { recordUsage } from "../../modules/api-keys/usage.service.js";
// Jarvis, the Hub assistant.
// One question = a loop: Claude replies, asks for lookups, we run them as the asking person, send the results
// back, until Claude answers. Every API message is saved unchanged and replayed on the next question.
// Actions (phase 2) pause the loop: they're saved as pending and shown with Confirm / Cancel. Confirm runs them
// (as the person) and the loop carries on with their results; Cancel, or asking something else, records "not done".
import { randomUUID } from "node:crypto";
import type { Block, Client, Message, ModelReply, TextBlock, ToolResultBlock, ToolUseBlock, Usage } from "./assistant.api-types.js";
import { and, asc, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { conflict, HttpError, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { users } from "../users/user.model.js";
import { assistantActions, assistantMessages, assistantThreads, type AssistantActionRow, type AssistantMessageRow } from "./assistant.model.js";
import { ASSISTANT_NAME, SYSTEM_PROMPT } from "./assistant.prompt.js";
import { actionFields, type Caller, isAction, prepareAction, runTool, toolLabel, toolsFor } from "./assistant.tools.js";
import { voiceReady } from "./assistant.voice.js";

/** Claude calls per question (each may run several lookups). */
const MAX_STEPS = 8;
/** Questions per conversation before we ask for a fresh one (keeps replies fast and cheap). */
const MAX_QUESTIONS = 30;
const DAY = 24 * 60 * 60 * 1000;

let client: Client | undefined;
/** Loaded on first use: the server boots without the SDK being touched. */
async function anthropic(): Promise<Client> {
  if (!config.assistant.apiKey) throw serviceUnavailable(`${ASSISTANT_NAME} isn't set up yet (no Anthropic key).`);
  if (!client) {
    // Typed here, not from the SDK's own types (see assistant.api-types.ts).
    const { Anthropic } = (await import("@anthropic-ai/sdk")) as unknown as { Anthropic: new (options: { apiKey: string }) => Client };
    client = new Anthropic({ apiKey: config.assistant.apiKey });
  }
  return client;
}

const chicagoNow = () =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date());

async function questionsToday(userId: string): Promise<number> {
  const [row] = await getOrm()
    .select({ n: count() })
    .from(assistantMessages)
    .innerJoin(assistantThreads, eq(assistantThreads.id, assistantMessages.threadId))
    .where(and(eq(assistantThreads.userId, userId), eq(assistantMessages.asked, 1), gte(assistantMessages.createdAt, new Date(Date.now() - DAY))));
  return row?.n ?? 0;
}

export async function status(user: AuthUser) {
  return { enabled: Boolean(config.assistant.apiKey), voice: voiceReady(), name: ASSISTANT_NAME, dailyLimit: config.assistant.dailyLimit, usedToday: await questionsToday(user.id) };
}

export async function listThreads(user: AuthUser) {
  return getOrm()
    .select({ id: assistantThreads.id, title: assistantThreads.title, updatedAt: assistantThreads.updatedAt })
    .from(assistantThreads)
    .where(eq(assistantThreads.userId, user.id))
    .orderBy(desc(assistantThreads.updatedAt))
    .limit(30);
}

async function ownThread(user: AuthUser, id: string) {
  const [thread] = await getOrm().select().from(assistantThreads).where(and(eq(assistantThreads.id, id), eq(assistantThreads.userId, user.id)));
  if (!thread) throw notFound("Conversation not found.");
  return thread;
}

const loadMessages = (threadId: string) =>
  getOrm().select().from(assistantMessages).where(eq(assistantMessages.threadId, threadId)).orderBy(asc(assistantMessages.seq));

export async function getThread(user: AuthUser, id: string) {
  const thread = await ownThread(user, id);
  const [rows, actions] = await Promise.all([
    loadMessages(id),
    getOrm().select().from(assistantActions).where(eq(assistantActions.threadId, id)).orderBy(asc(assistantActions.createdAt)),
  ]);
  const pending = actions.filter(a => a.status === "pending").map(a => ({
    id: a.id, label: toolLabel(a.tool), summary: a.summary, fields: actionFields(a.tool, a.input),
  }));
  return { id: thread.id, title: thread.title, messages: present(rows, actions), pending };
}

export async function deleteThread(user: AuthUser, id: string) {
  await ownThread(user, id);
  await getOrm().delete(assistantThreads).where(eq(assistantThreads.id, id));
  return { deleted: true };
}

export type ChatItem =
  | { role: "user"; text: string; at: string }
  | { role: "assistant"; text: string; steps: string[]; at: string };

/** Stored API messages → what the chat shows: questions, answers, the lookups made and the actions taken. */
function present(rows: AssistantMessageRow[], actions: AssistantActionRow[]): ChatItem[] {
  const byCall = new Map(actions.map(a => [a.toolUseId, a]));
  const items: ChatItem[] = [];
  for (const row of rows) {
    const blocks = row.content as Block[];
    if (row.role === "user") {
      if (!row.asked) continue; // lookup results
      const texts = blocks.filter((b): b is TextBlock => b.type === "text");
      items.push({ role: "user", text: texts.at(-1)?.text ?? "", at: row.createdAt.toISOString() });
      continue;
    }
    const last = items.at(-1);
    const reply = last?.role === "assistant" ? last : { role: "assistant" as const, text: "", steps: [], at: row.createdAt.toISOString() };
    if (reply !== last) items.push(reply);
    for (const b of blocks) {
      if (b.type === "text" && b.text.trim()) reply.text = reply.text ? `${reply.text}\n\n${b.text}` : b.text;
      if (b.type !== "tool_use") continue;
      let label = toolLabel(b.name);
      if (isAction(b.name)) {
        const action = byCall.get(b.id);
        if (!action || action.status === "pending" || action.status === "running") continue; // the Confirm card shows it
        label = action.status === "done" ? `✓ ${label}` : action.status === "failed" ? `✗ ${label} (failed)` : `Not done: ${action.summary}`;
      }
      if (!reply.steps.includes(label)) reply.steps.push(label);
    }
  }
  return items;
}

async function append(threadId: string, role: "user" | "assistant", content: unknown[], extra: { asked?: boolean; usage?: Record<string, number> } = {}) {
  await getOrm().insert(assistantMessages).values({ threadId, role, content, asked: extra.asked ? 1 : 0, usage: extra.usage });
}

function usageOf(u: Usage): Record<string, number> {
  return {
    input: u.input_tokens,
    output: u.output_tokens,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
  };
}

function apiFailure(error: unknown): HttpError {
  const message = error instanceof Error ? error.message : String(error);
  logger.warn("Assistant call failed", { status: (error as { status?: number }).status, error: message.slice(0, 300) });
  // By the API's status code (the SDK's error classes would bring its types back in).
  const status = (error as { status?: number }).status;
  if (status === 401 || status === 403) {
    return serviceUnavailable(`${ASSISTANT_NAME}'s Anthropic key was rejected. Check the key in the server settings.`);
  }
  if (status === 429) return new HttpError(429, "rate_limited", `${ASSISTANT_NAME} is busy right now. Try again in a minute.`);
  if (status === 400 && /credit|billing|balance/i.test(message)) {
    return serviceUnavailable(`${ASSISTANT_NAME}'s Anthropic account is out of credit.`);
  }
  // Anthropic's own reason (no secrets in it) so a failure can be diagnosed from the browser too.
  return new HttpError(502, "assistant_failed", `${ASSISTANT_NAME} couldn't answer just now. Try again.`,
    { anthropicStatus: status ?? null, reason: message.slice(0, 500) });
}

type ToolResult = ToolResultBlock;
const result = (id: string, content: string, error = false): ToolResult => ({ type: "tool_result", tool_use_id: id, content, ...(error ? { is_error: true } : {}) });

/**
 * Claude ⇄ lookups until Claude answers ("answered"), or until it proposes actions ("waiting": they're saved as
 * pending and the call waits for Confirm / Cancel).
 */
async function runLoop(caller: Caller, threadId: string): Promise<"answered" | "waiting"> {
  const sdk = await anthropic();
  const history: Message[] = (await loadMessages(threadId)).map(r => ({ role: r.role, content: r.content as Block[] }));
  const tools = toolsFor(caller.user);
  for (let step = 0; step < MAX_STEPS; step++) {
    let response: ModelReply;
    try {
      response = await sdk.beta.messages.create({
        model: config.assistant.model,
        max_tokens: 16_000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default", // if the model declines, Anthropic retries on a suitable model
        output_config: { effort: config.assistant.effort },
        cache_control: { type: "ephemeral" }, // reuse the instructions, tool list and history between calls
        system: SYSTEM_PROMPT,
        tools,
        messages: history,
      });
    } catch (error) {
      throw apiFailure(error);
    }
    history.push({ role: "assistant", content: response.content });
    await recordUsage("anthropic", response.model ?? config.assistant.model, response.usage);
    await append(threadId, "assistant", response.content, { usage: usageOf(response.usage) });

    const calls = response.content.filter((b): b is ToolUseBlock => b.type === "tool_use");
    // A refusal or a cut-off reply can leave a half-written call: never run it (repairOpenCalls answers it later).
    if (response.stop_reason !== "tool_use" || calls.length === 0) return "answered";

    const results: ToolResult[] = [];
    const proposed: { call: ToolUseBlock; input: Record<string, unknown>; summary: string }[] = [];
    await Promise.all(calls.map(async call => {
      if (!isAction(call.name)) {
        const { text, error } = await runTool(caller, call.name, call.input);
        results.push(result(call.id, text, error));
        return;
      }
      const prep = prepareAction(caller.user, call.name, call.input);
      if (!prep.ok) results.push(result(call.id, prep.error, true));
      else proposed.push({ call, input: prep.input, summary: prep.summary });
    }));

    if (proposed.length) {
      const db = getOrm();
      await db.insert(assistantActions).values(proposed.map(p => ({
        id: randomUUID(), threadId, userId: caller.user.id, toolUseId: p.call.id, tool: p.call.name, input: p.input, summary: p.summary,
      })));
      await db.update(assistantThreads).set({ pendingResults: results }).where(eq(assistantThreads.id, threadId));
      return "waiting";
    }
    history.push({ role: "user", content: results });
    await append(threadId, "user", results);
  }
  return "answered";
}

/**
 * Pending actions left unanswered (the person cancelled, or asked something else): record them as not done and
 * send Claude their results, so the conversation stays valid.
 */
async function closePending(threadId: string, status: "cancelled" | "expired", message: string): Promise<boolean> {
  const db = getOrm();
  const closed = await db.update(assistantActions).set({ status, decidedAt: new Date(), result: message })
    .where(and(eq(assistantActions.threadId, threadId), eq(assistantActions.status, "pending"))).returning();
  if (!closed.length) return false;
  const [thread] = await db.select({ pendingResults: assistantThreads.pendingResults }).from(assistantThreads).where(eq(assistantThreads.id, threadId));
  const results = [...((thread?.pendingResults ?? []) as ToolResult[]), ...closed.map(a => result(a.toolUseId, message))];
  await append(threadId, "user", results);
  await db.update(assistantThreads).set({ pendingResults: null }).where(eq(assistantThreads.id, threadId));
  return true;
}

/** A call Claude made that never got a result (a failed step): answer it, or Claude rejects the conversation. */
async function repairOpenCalls(threadId: string) {
  const [last] = await getOrm().select().from(assistantMessages).where(eq(assistantMessages.threadId, threadId)).orderBy(desc(assistantMessages.seq)).limit(1);
  if (last?.role !== "assistant") return;
  const open = (last.content as Block[]).filter((b): b is ToolUseBlock => b.type === "tool_use");
  if (open.length) await append(threadId, "user", open.map(b => result(b.id, "Not run.", true)));
}

const touch = (threadId: string) => getOrm().update(assistantThreads).set({ updatedAt: new Date() }).where(eq(assistantThreads.id, threadId));

async function finish(user: AuthUser, threadId: string) {
  const thread = await getThread(user, threadId);
  const reply = thread.messages.at(-1);
  if (!thread.pending.length && reply?.role === "assistant" && !reply.text) reply.text = "I couldn't put an answer together for that. Try asking another way.";
  return thread;
}

/** Asks one question (in a new conversation when threadId is missing) and returns the updated conversation. */
export async function ask(caller: Caller, input: { threadId?: string; text: string }) {
  const { user } = caller;
  await anthropic(); // "not set up" before anything is saved
  if ((await questionsToday(user.id)) >= config.assistant.dailyLimit) {
    throw new HttpError(429, "daily_limit", `You've reached today's limit of ${config.assistant.dailyLimit} questions. It resets over the next 24 hours.`);
  }

  const db = getOrm();
  let threadId = input.threadId;
  if (threadId) {
    await ownThread(user, threadId);
    const [asked] = await db.select({ n: count() }).from(assistantMessages).where(and(eq(assistantMessages.threadId, threadId), eq(assistantMessages.asked, 1)));
    if ((asked?.n ?? 0) >= MAX_QUESTIONS) throw new HttpError(409, "thread_full", "This conversation is long. Start a new chat to keep answers quick.");
    if (!(await closePending(threadId, "expired", "Not done: the person asked something else instead of confirming. Nothing was changed."))) {
      await repairOpenCalls(threadId);
    }
  } else {
    threadId = randomUUID();
    const title = input.text.replace(/\s+/g, " ").trim().slice(0, 80);
    await db.insert(assistantThreads).values({ id: threadId, userId: user.id, title });
  }

  await append(threadId, "user", [
    { type: "text", text: `<context>Now: ${chicagoNow()} (Chicago). Asking: ${user.name} <${user.email}>, role: ${user.role}.</context>` },
    { type: "text", text: input.text },
  ], { asked: true });
  try {
    await runLoop(caller, threadId);
  } finally {
    await touch(threadId);
  }
  return finish(user, threadId);
}

/** Confirm: runs the waiting actions as the person, then lets Claude report back. */
export async function confirm(caller: Caller, threadId: string) {
  const { user } = caller;
  await ownThread(user, threadId);
  await anthropic();
  const db = getOrm();
  // Claimed in one step, so a double tap can't run an action twice.
  const claimed = await db.update(assistantActions).set({ status: "running", decidedAt: new Date() })
    .where(and(eq(assistantActions.threadId, threadId), eq(assistantActions.status, "pending"))).returning();
  if (!claimed.length) throw conflict("Nothing is waiting for your confirmation.");

  const done: ToolResult[] = [];
  for (const action of claimed) {
    const { text, error } = await runTool(caller, action.tool, action.input);
    await db.update(assistantActions).set({ status: error ? "failed" : "done", result: text.slice(0, 2000) }).where(eq(assistantActions.id, action.id));
    logger.info("Assistant action", { user: user.email, tool: action.tool, status: error ? "failed" : "done" });
    done.push(result(action.toolUseId, error ? `Failed: ${text}` : `Done. The Hub answered: ${text}`, error));
  }
  const [thread] = await db.select({ pendingResults: assistantThreads.pendingResults }).from(assistantThreads).where(eq(assistantThreads.id, threadId));
  await append(threadId, "user", [...((thread?.pendingResults ?? []) as ToolResult[]), ...done]);
  await db.update(assistantThreads).set({ pendingResults: null }).where(eq(assistantThreads.id, threadId));
  try {
    await runLoop(caller, threadId);
  } finally {
    await touch(threadId);
  }
  return finish(user, threadId);
}

/** Cancel: nothing runs; Claude is told so (no extra model call). */
export async function cancel(user: AuthUser, threadId: string) {
  await ownThread(user, threadId);
  if (!(await closePending(threadId, "cancelled", "The person cancelled this. Nothing was changed."))) throw conflict("Nothing is waiting for your confirmation.");
  await append(threadId, "assistant", [{ type: "text", text: "Okay, I didn't change anything." }]);
  await touch(threadId);
  return getThread(user, threadId);
}

// ---------- Admin: action log and usage ----------

/** Every action Jarvis proposed, newest first. */
export async function actionLog(limit = 300) {
  const rows = await getOrm()
    .select({ action: assistantActions, name: users.name, email: users.email })
    .from(assistantActions)
    .innerJoin(users, eq(users.id, assistantActions.userId))
    .orderBy(desc(assistantActions.createdAt))
    .limit(limit);
  return rows.map(({ action: a, name, email }) => ({
    id: a.id, threadId: a.threadId, userName: name, userEmail: email, tool: a.tool, label: toolLabel(a.tool), summary: a.summary,
    fields: actionFields(a.tool, a.input), status: a.status, result: a.result, createdAt: a.createdAt, decidedAt: a.decidedAt,
  }));
}

/** USD per million tokens: input, output, cache read, cache write (5-minute). For the estimate only. */
const RATES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
};

/** Questions, tokens and estimated cost per person over the last `days` days. */
export async function usage(days = 30) {
  const since = new Date(Date.now() - days * DAY);
  const n = (key: string) => sql<number>`coalesce(sum((${assistantMessages.usage}->>${key})::bigint), 0)::bigint`.mapWith(Number);
  const rows = await getOrm()
    .select({
      name: users.name, email: users.email,
      questions: sql<number>`coalesce(sum(${assistantMessages.asked}), 0)::int`.mapWith(Number),
      input: n("input"), output: n("output"), cacheRead: n("cacheRead"), cacheWrite: n("cacheWrite"),
    })
    .from(assistantMessages)
    .innerJoin(assistantThreads, eq(assistantThreads.id, assistantMessages.threadId))
    .innerJoin(users, eq(users.id, assistantThreads.userId))
    .where(gte(assistantMessages.createdAt, since))
    .groupBy(users.name, users.email);
  const rate = RATES[config.assistant.model];
  const cost = (r: { input: number; output: number; cacheRead: number; cacheWrite: number }) =>
    rate ? (r.input * rate[0] + r.output * rate[1] + r.cacheRead * rate[2] + r.cacheWrite * rate[3]) / 1_000_000 : null;
  const people = rows.map(r => ({ ...r, cost: cost(r) })).sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.questions - a.questions);
  const [actions] = await getOrm().select({ n: count() }).from(assistantActions)
    .where(and(gte(assistantActions.createdAt, since), inArray(assistantActions.status, ["done", "failed"])));
  return {
    days, model: config.assistant.model, enabled: Boolean(config.assistant.apiKey), people,
    totals: {
      questions: people.reduce((t, p) => t + p.questions, 0),
      actionsRun: actions?.n ?? 0,
      cost: rate ? people.reduce((t, p) => t + (p.cost ?? 0), 0) : null,
    },
  };
}
