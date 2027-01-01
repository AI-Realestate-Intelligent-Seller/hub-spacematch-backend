// The Coding desk in Slack. A Hub admin mentions the bot (or DMs it) with a change:
//   1. the request (plus the thread's earlier messages and any screenshots) becomes a task draft (Gemini, as Voice);
//   2. the AI plans it (coding.plan.ts); the bot's "on it" message shows progress, then the plan is posted with
//      "Build it" / "Cancel" buttons. Mentioning the bot in the thread (any reply in a DM) changes the request and plans again;
//   3. "Build it" (or "ok build") starts the Coding desk task with that plan;
//   4. the task's news (ready to preview, needs you, live) is posted in the thread; mentions ask for changes;
//   5. "Approve" / "Reject" on the ready message (or mentioning the bot with "approve" / "reject") finish it, as in the Hub.
//      The buttons carry the commits that were announced, so a newer version is never approved unseen;
//      a task that changes the database is approved only with the button, which asks to confirm that.
// Anything that isn't a change to the Hub (a question, "summarize my emails", a lookup) goes to Kohda instead,
// as the Hub user behind the Slack account: slack.chat.ts. Admins' new messages are sorted by kindOf();
// "feature:" / "bug:" forces the Coding desk, "ask:" forces Kohda. Everyone else always talks to Kohda.
// In a workspace with standalone Kohda's bot, Kohda gets the messages and asks here first (handleKohdaEvent): the Hub
// takes the ones for the Coding desk and Kohda answers the rest. That bot can open popups, so its plan and ready
// messages also have buttons to answer the plan's questions and to write what should change ("coding_ask_…").
// Plans are followed by the coding-sync cron (syncSlackThreads); the thread's row is in slack_threads.
import { and, eq, gt, inArray, isNotNull, isNull, like, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { HttpError } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { previewLinkOf } from "../coding/coding.drawn.js";
import { type CodingTask, codingTasks } from "../coding/coding.model.js";
import { planBody, planStatus, startPlan, stopPlan } from "../coding/coding.plan.js";
import { approvalOf, approve, approveBody, askForChanges, create, DEFAULT_BUDGET, onTaskNews, reject, taskBody, uploadShot } from "../coding/coding.service.js";
import { draftFromVoice } from "../coding/coding.voice.js";
import { pickRepo, repoOf, writableRepos } from "../coding/coding.repos.js";
import { findActiveUserByEmail } from "../users/user.service.js";
import { chatAction, chatReply, kindOf, startChat, stripPrefix } from "./slack.chat.js";
import * as slack from "./slack.client.js";
import { type SlackThread, slackThreads } from "./slack.model.js";
import { currentTeam, kohdaTeam, viaKohda, withTeam } from "./slack.team.js";

const MINUTE = 60_000;
const PLAN_TIMEOUT_MS = 25 * MINUTE;
const MAX_SHOTS = 5;
const MAX_SHOT_BYTES = 4 * 1024 * 1024;
const MAX_DETAILS = 10_000;
const LOADER = ":hourglass_flowing_sand:";

export type SlackEvent = {
  type?: string; subtype?: string; bot_id?: string; user?: string; channel?: string; channel_type?: string;
  ts?: string; thread_ts?: string; text?: string; files?: slack.SlackFile[];
};
type Action = {
  type?: string; user?: { id?: string }; actions?: { action_id?: string; value?: string }[];
  container?: { channel_id?: string; message_ts?: string }; message?: { text?: string; blocks?: slack.Block[] };
};

// ---- Words and formatting (pure, tested) --------------------------------------------------------------------

export const stripMentions = (text: string) => text.replace(/<@[A-Z0-9]+(\|[^>]*)?>/g, "").replace(/\s+/g, " ").trim();

/** What a short reply means. Anything else is more detail for the request. */
export function intentOf(text: string): "build" | "cancel" | "retry" | "approve" | "reject" | null {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, "");
  if (/^(ok(ay)?[, ]+)?(build( it)?|go( ahead)?|start( it)?|ship it|do it|yes( please)?|looks good,? build( it)?|:\+1:|👍)$/.test(t)) return "build";
  if (/^(cancel|stop|never ?mind|forget it|don'?t build( it)?)$/.test(t)) return "cancel";
  if (/^(try again|retry|again|plan again)$/.test(t)) return "retry";
  if (/^(reject( it)?|discard( it)?|throw it away)$/.test(t)) return "reject";
  if (t.length < 40 && /\bapprove\b/.test(t) && !/\b(don'?t|not|never)\b/.test(t)) return "approve";
  return null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The plan as Slack text: label lines bold, "- " lines as bullets, in pieces Slack accepts (3000 a block). */
export function planMrkdwn(plan: string): string[] {
  const lines = plan.split("\n").map(raw => {
    const line = raw.trim().replace(/\*\*/g, "");
    const item = line.match(/^[-*•]\s+(.*)/);
    if (item) return `•  ${esc(item[1]!)}`;
    if (/^#*\s*[^.!?]{2,48}:$/.test(line)) return `\n*${esc(line.replace(/^#+\s*/, "").replace(/:$/, ""))}*`;
    return esc(line.replace(/^#+\s*/, ""));
  });
  const pieces: string[] = [];
  let piece = "";
  for (const line of lines) {
    if (piece.length + line.length + 1 > 2800) {
      pieces.push(piece.trim());
      piece = "";
    }
    piece += `${line}\n`;
  }
  if (piece.trim()) pieces.push(piece.trim());
  return pieces.slice(0, 20);
}

const NONE = /^(none|no questions?|nothing|n\/?a)\b[\s.!]*(at this (time|point)|for now|right now)?[\s.!]*$/i;
/** What the plan asks, one string each (the same reading as the Hub's plan box: frontend admin/components/CodingPlan.jsx). */
export function questionsIn(plan: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const raw of plan.replaceAll("’", "'").split("\n")) {
    let line = raw.trim();
    const label = line.replace(/^#+\s*|\*\*/g, "").match(/^(what you'll get|where|how i'll build it|questions|assumptions|size)\s*:\s*(.*)$/i);
    if (label) {
      inside = label[1]!.toLowerCase() === "questions";
      line = label[2]!.trim();
    }
    if (!inside || !line) continue;
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    const text = (item ? item[1]! : line).replaceAll("**", "").trim();
    if (NONE.test(text)) continue;
    if (item || label || !out.length) out.push(text);
    else out[out.length - 1] += ` ${text}`;
  }
  return out.filter(Boolean).slice(0, 8);
}

/** A button that opens a popup with a box per question. Slack keeps at most 2000 characters on a button. */
export function askButton(id: string, text: string, value: { t: string; l?: string; q: string[] }, primary = false): slack.Block {
  let most = 1500;
  let packed = JSON.stringify(value);
  while (packed.length > 1900) {
    packed = JSON.stringify({ ...value, q: value.q.map(q => (q.length > most ? `${q.slice(0, most)}…` : q)) });
    most = Math.floor(most * 0.8);
  }
  return { type: "button", action_id: `coding_ask_${id}`, text: { type: "plain_text", text }, value: packed, ...(primary ? { style: "primary" } : {}) };
}

const link = (url: string, label: string) => `<${url}|${label}>`;
const taskUrl = (id: string) => `${config.appUrl}/admin-panel/coding/${id}`;
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** "3 min" / "1 h 05 min" since a time. */
export function since(from: Date, now = Date.now()) {
  const min = Math.max(0, Math.floor((now - from.getTime()) / MINUTE));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}
const WORKING = ["working", "checking", "deploying"] as const;
const STAGE: Record<string, string> = {
  working: "Building: the AI is writing the code",
  checking: "Checking: tests and the preview build",
  deploying: "Going live",
};
const spent = (task: { costCents?: number; spentCents?: number }) => task.costCents ?? task.spentCents ?? 0;
/** The task's status message while it's being built (updated by the coding-sync cron). */
const buildingLine = (task: Pick<CodingTask, "id" | "number" | "status" | "createdAt" | "note"> & { costCents?: number; spentCents?: number }) =>
  `${LOADER} *Task #${task.number}* · ${STAGE[task.status] ?? task.status} (${since(task.createdAt)}${spent(task) ? ` · ${dollars(spent(task))} so far` : ""})${task.note ? `\n_${esc(task.note).slice(0, 300)}_` : ""}\n${link(taskUrl(task.id), "Open it in the Hub")}`;

const repoLine = (t: Pick<SlackThread, "repo">) => `*Repo:* ${t.repo ? `\`${esc(t.repo)}\` (your own GitHub repository: Approve merges its pull request)` : "SpaceMatch Hub"}`;

export function planBlocks(t: SlackThread, plan: string, costCents: number): slack.Block[] {
  const popups = Boolean(viaKohda(t.teamId));
  const questions = popups ? questionsIn(plan) : [];
  return [
    { type: "header", text: { type: "plain_text", text: `Plan: ${t.title}`.slice(0, 150) } },
    { type: "section", text: { type: "mrkdwn", text: `${repoLine(t)}\nWrong code? Mention me with \`repo: <name>\` or \`repo: hub\` and I'll plan it again there.` } },
    ...planMrkdwn(plan).map(text => ({ type: "section", text: { type: "mrkdwn", text } })),
    { type: "context", elements: [{ type: "mrkdwn", text: `Planning cost ${dollars(costCents)}, counted in the task's ${dollars(DEFAULT_BUDGET)} budget. Mention me in this thread to change something; I'll update the plan.` }] },
    {
      type: "actions",
      elements: [
        ...(questions.length ? [askButton("answers", questions.length > 1 ? "Answer its questions" : "Answer its question", { t: t.id, q: questions }, true)] : []),
        { type: "button", action_id: "coding_build", text: { type: "plain_text", text: questions.length ? "Build with its assumptions" : "Build it" }, ...(questions.length ? {} : { style: "primary" }), value: t.id },
        ...(popups ? [askButton("plan", "Change the plan", { t: t.id, l: "Change the plan", q: ["What should change in the plan?"] })] : []),
        { type: "button", action_id: "coding_cancel", text: { type: "plain_text", text: "Cancel" }, value: t.id },
      ],
    },
  ];
}

/** The plan message once it's decided: same text, the buttons replaced by what happened. */
async function closePlanMessage(t: SlackThread, outcome: string) {
  if (!t.planTs || !t.plan) return;
  const blocks = planBlocks(t, t.plan, 0).slice(0, -2);
  await slack.update(t.channel, t.planTs, `Plan: ${t.title}`, [...blocks, { type: "context", elements: [{ type: "mrkdwn", text: outcome }] }]);
}

// ---- Rows ---------------------------------------------------------------------------------------------------

const db = () => getOrm();
async function save(t: SlackThread, patch: Partial<typeof slackThreads.$inferInsert>) {
  const [row] = await db().update(slackThreads).set({ ...patch, updatedAt: new Date() }).where(eq(slackThreads.id, t.id)).returning();
  return row ?? t;
}
const findThread = async (channel: string, threadTs: string) =>
  (await db().select().from(slackThreads).where(and(eq(slackThreads.channel, channel), eq(slackThreads.threadTs, threadTs))))[0];

/** One step at a time per thread (a button click, a reply and the cron can meet). */
async function claim(id: string) {
  for (let i = 0; i < 8; i++) {
    const [row] = await db().update(slackThreads).set({ lockedUntil: sql`now() + interval '300 seconds'` })
      .where(and(eq(slackThreads.id, id), or(isNull(slackThreads.lockedUntil), lt(slackThreads.lockedUntil, sql`now()`)))).returning();
    if (row) return row;
    await new Promise(r => setTimeout(r, 750));
  }
  return null;
}
const release = (id: string) => db().update(slackThreads).set({ lockedUntil: null }).where(eq(slackThreads.id, id));
/** Runs with the thread's row locked; false when it stayed busy (another message is still being handled). */
async function locked(id: string, run: (t: SlackThread) => Promise<unknown>) {
  const t = await claim(id);
  if (!t) return false;
  try {
    await run(t);
  } finally {
    await release(id);
  }
  return true;
}

/** The Hub user behind a Slack user (matched by the email on their Slack profile). */
async function hubUserFor(slackUser: string): Promise<AuthUser | null> {
  const email = await slack.emailOf(slackUser);
  const u = email ? await findActiveUserByEmail(email) : undefined;
  return u ? { id: u.id, email: u.email, name: u.name, role: u.role } : null;
}
async function adminFor(slackUser: string): Promise<AuthUser | null> {
  const u = await hubUserFor(slackUser);
  return u?.role === "admin" ? u : null;
}
const NOT_USER = "I only work for people with a Hub account. Your Slack email has to be the one you sign in to the Hub with.";
const BUSY = `${LOADER} I'm still on your last message here. Send this again once that answer is posted.`;
const NOT_ADMIN = "Only Hub admins can ask me for changes to the Hub. Your Slack email has to be the one you sign in to the Hub with as an admin.";
const OWN_ONLY = "This request is for the GitHub repository of the admin who asked, so only they can steer, build or approve it.";
const said = (e: unknown, fallback: string) => (e instanceof HttpError ? e.message : fallback);

// ---- Events -------------------------------------------------------------------------------------------------

/**
 * Is this event addressed to the bot? Channels: only an @mention (app_mention), in threads too, since
 * people talk to each other there. (A mention also arrives as a plain message event: skipped, the
 * app_mention copy handles it.) DMs: every message, mentioned or not; Slack sends no app_mention there.
 */
export function isForMe(e: Pick<SlackEvent, "type" | "channel_type">): boolean {
  if (e.type === "app_mention") return e.channel_type !== "im";
  return e.type === "message" && e.channel_type === "im";
}

/** A mention (channels: the only way in, threads too) or a DM. */
export async function handleEvent(e: SlackEvent) {
  if (!e.channel || !e.user || !e.ts || e.bot_id || (e.subtype && e.subtype !== "file_share")) return;
  if (e.type !== "app_mention" && e.type !== "message") return;
  if (!isForMe(e)) return;
  const dm = e.channel_type === "im";
  const root = e.thread_ts ?? e.ts;
  const thread = await findThread(e.channel, root);
  if (dm && e.thread_ts && !thread) return;
  const text = stripMentions(e.text ?? "");
  const user = await hubUserFor(e.user);
  if (!user) {
    if (e.type === "app_mention" || dm || thread) await slack.post(e.channel, root, NOT_USER);
    return;
  }
  if (thread?.state === "chat") {
    if (!(await locked(thread.id, t => chatReply(t, user, text, e.files, e.ts)))) await slack.post(e.channel, root, BUSY);
    return;
  }
  if (thread) {
    if (user.role !== "admin") return void (await slack.post(e.channel, root, NOT_ADMIN));
    return void (await locked(thread.id, t => reply(t, user, text, e)));
  }
  // A new message: a change to the Hub (admins) or anything else (Kohda).
  const kind = user.role === "admin" ? await kindOf(text) : "chat";
  const asked = stripPrefix(text);
  if (kind === "code") return newRequest(user, e, root, asked);
  const row = await startChat(user, { channel: e.channel, user: e.user }, root, asked);
  if (row) await locked(row.id, t => chatReply(t, user, asked, e.files, e.ts));
}

/** A new message to standalone Kohda's bot, from someone it knows. True when the Coding desk took it; else Kohda answers. */
export async function handleKohdaEvent(e: SlackEvent): Promise<boolean> {
  if (!e.channel || !e.user || !e.ts) return false;
  const root = e.thread_ts ?? e.ts;
  const thread = await findThread(e.channel, root);
  const mine = thread && thread.teamId === currentTeam() && thread.state !== "chat" ? thread : null;
  const text = stripMentions(e.text ?? "");
  if (!mine && (thread || (e.channel_type === "im" && e.thread_ts))) return false; // another conversation
  const actor = await adminFor(e.user);
  if (mine) {
    if (!actor) return false; // anyone may talk to Kohda in this thread; only admins steer its coding task
    if (!(await locked(mine.id, t => reply(t, actor, text, e)))) await slack.post(e.channel, root, BUSY);
    return true;
  }
  if (!actor || (await kindOf(text)) !== "code") return false;
  await newRequest(actor, e, root, stripPrefix(text));
  return true;
}

async function saveShots(actor: AuthUser, files: slack.SlackFile[] = []) {
  const keys: string[] = [];
  for (const f of files.filter(x => (x.mimetype ?? "").startsWith("image/")).slice(0, MAX_SHOTS)) {
    if ((f.size ?? 0) > MAX_SHOT_BYTES) continue;
    const body = await slack.download(f);
    if (!body) continue;
    try {
      keys.push((await uploadShot(actor, body, f.mimetype!)).key);
    } catch (e) {
      logger.info("slack: screenshot not kept", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    }
  }
  return keys;
}

/** The Slack message (and the thread before it) → title / details / finished when. */
async function toTask(text: string, context: string) {
  const asked = context ? `Earlier in the Slack thread:\n${context}\n\nThe request:\n${text}` : text;
  let draft = { title: "", details: "", doneWhen: "" };
  try {
    draft = await draftFromVoice({ transcript: asked });
  } catch (e) {
    logger.info("slack: request not reworded, using it as written", { error: String((e as Error)?.message ?? e).slice(0, 200) });
  }
  const title = draft.title.length >= 3 ? draft.title : (text.split(/[.\n]/)[0] ?? "").slice(0, 80).trim() || "Change asked in Slack";
  // The wording is the AI's; the original stays with it so nothing said in Slack is lost.
  const details = `${draft.details.length >= 10 ? `${draft.details}\n\n` : ""}As asked in Slack:\n${asked}`.slice(0, MAX_DETAILS);
  return { title: title.length >= 3 ? title : `${title} (Slack)`, details, doneWhen: draft.doneWhen };
}

async function newRequest(actor: AuthUser, e: SlackEvent, root: string, text: string) {
  const channel = e.channel!;
  if (text.length < 10 && !e.files?.length) {
    await slack.post(channel, root, "Tell me what should change in the Hub: which page, what happens now, and what should happen instead. Screenshots help.");
    return;
  }
  const statusTs = await slack.post(channel, root, `${LOADER} On it. Reading your request…`);
  const earlier = e.thread_ts && e.thread_ts !== e.ts ? await slack.threadMessages(channel, e.thread_ts, e.ts!) : [];
  const draft = await toTask(text, earlier.map(m => stripMentions(m.text ?? "")).filter(Boolean).join("\n"));
  const shotKeys = await saveShots(actor, e.files);
  // Which code: the Hub, or one of the admin's own GitHub repos (asked when it isn't clear).
  const names = await repoNames(actor);
  const choice = await repoOf(text, names);
  const [row] = await db().insert(slackThreads).values({
    id: newId(), teamId: currentTeam(), channel, threadTs: root, requestedBy: actor.email, slackUser: e.user!, title: draft.title, details: draft.details,
    doneWhen: draft.doneWhen || null, shotKeys, statusTs, repo: names.includes(choice) ? choice : null, state: choice === "unclear" ? "repo" : "planning",
  }).onConflictDoNothing().returning();
  if (!row) return; // the same message arrived twice
  if (choice === "unclear") return void (await askRepo(row, text, names));
  await locked(row.id, t => plan(t, actor, false));
}

const repoNames = (actor: AuthUser) => writableRepos(actor).then(w => w.repos.map(r => r.fullName), () => [] as string[]);

/** "Which code is this for?": the Hub plus the admin's repos that look closest to the request. */
async function askRepo(t: SlackThread, text: string, names: string[]) {
  const words = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3));
  const score = (n: string) => n.toLowerCase().split(/[^a-z0-9]+/).filter(w => words.has(w)).length;
  const close = names.map((n, i) => [n, score(n), i] as const).sort((a, b) => b[1] - a[1] || a[2] - b[2]).slice(0, 4).map(([n]) => n);
  const button = (label: string, repo: string) => ({ type: "button", action_id: `coding_repo_${repo === "hub" ? "hub" : close.indexOf(repo)}`, text: { type: "plain_text", text: label.slice(0, 75) }, value: JSON.stringify({ t: t.id, r: repo }) });
  const note = "Which code is this change for?";
  if (t.statusTs) await slack.update(t.channel, t.statusTs, `:question: ${note}`);
  await slack.post(t.channel, t.threadTs, note, [
    { type: "section", text: { type: "mrkdwn", text: `*${note}* The Hub itself, or one of your own GitHub repositories?` } },
    { type: "actions", elements: [button("SpaceMatch Hub", "hub"), ...close.map(n => button(n, n))] },
    { type: "context", elements: [{ type: "mrkdwn", text: "Not listed? Mention me with `repo: owner/name`." }] },
  ]);
}

/** "repo: owner/name", "repo: hub" or a bare repo name: the repo the admin picked, or null. */
async function repoFromReply(actor: AuthUser, text: string): Promise<string | null> {
  const said = text.trim().replace(/^repo\s*[:=-]\s*/i, "").replace(/[`*]/g, "").trim();
  if (/^(the\s+)?(hub|spacematch( hub)?)$/i.test(said)) return "hub";
  const names = await repoNames(actor);
  return names.find(n => n.toLowerCase() === said.toLowerCase()) ?? pickRepo(`in ${said}:`, names);
}

/** The admin picked the repo (button or reply): plan it there. A plan for another repo is made again. */
async function useRepo(t: SlackThread, actor: AuthUser, repo: string) {
  const next = repo === "hub" ? null : repo;
  if (t.state !== "repo" && next === t.repo) return void (await slack.post(t.channel, t.threadTs, `It's already for ${next ?? "the SpaceMatch Hub"}.`));
  if (t.state === "planning" && t.sessionId) await stopPlan(t.sessionId).catch(() => undefined);
  await closePlanMessage(t, `Moved to ${next ?? "the SpaceMatch Hub"} by ${esc(actor.name)}.`);
  const statusTs = await slack.post(t.channel, t.threadTs, `${LOADER} Got it: ${next ? `\`${esc(next)}\`` : "the SpaceMatch Hub"}. Planning…`);
  // A new session: a plan read one codebase only.
  await plan(await save(t, { repo: next, sessionId: null, planFile: null, plan: null, planTs: null, statusTs }), actor, false);
}

/** Starts (or restarts) the plan and says so in the "on it" message. */
async function plan(t: SlackThread, actor: AuthUser, again: boolean) {
  try {
    const started = await startPlan(actor, planBody.parse({
      title: t.title, details: t.details, doneWhen: t.doneWhen || undefined, shotKeys: t.shotKeys, budgetCents: DEFAULT_BUDGET,
      sessionId: again ? (t.sessionId ?? undefined) : undefined, repo: t.repo ?? undefined,
    }));
    const note = `${LOADER} Planning${t.repo ? ` in \`${esc(t.repo)}\`` : ""}: the AI is reading the code. I'll post the plan here, usually within a few minutes.`;
    const statusTs = t.statusTs ?? (await slack.post(t.channel, t.threadTs, note));
    if (t.statusTs) await slack.update(t.channel, t.statusTs, note);
    return await save(t, { state: "planning", sessionId: started.sessionId, planFile: started.file, plan: null, error: null, planTs: null, statusTs });
  } catch (e) {
    const why = said(e, "The plan couldn't be started.");
    await slack.post(t.channel, t.threadTs, `I couldn't start the plan: ${why}\nMention me with *try again*, or with more details.`);
    return save(t, { state: "failed", error: why });
  }
}

async function reply(t: SlackThread, actor: AuthUser, text: string, e: SlackEvent) {
  const intent = intentOf(text);
  // A personal repo's request is steered only by the admin whose GitHub it uses.
  if (t.repo && actor.email !== t.requestedBy) return void (await slack.post(t.channel, t.threadTs, OWN_ONLY));
  if (t.state === "repo" || (/^repo\s*[:=-]/i.test(text.trim()) && ["ready", "failed", "planning"].includes(t.state))) {
    if (intent === "cancel") return cancel(t, actor);
    const repo = await repoFromReply(actor, text);
    if (repo) return useRepo(t, actor, repo);
    return void (await slack.post(t.channel, t.threadTs, "I couldn't find that repository among the ones your GitHub connection can push to. Pick a button, or mention me with `repo: owner/name` or `repo: hub`."));
  }
  switch (t.state) {
    case "planning":
      await slack.post(t.channel, t.threadTs, "I'm still writing the plan. Once it's posted, mention me with your changes and I'll update it.");
      return;
    case "cancelled":
      await slack.post(t.channel, t.threadTs, "This request was cancelled. Mention me in a new message to ask for something else.");
      return;
    case "started":
      return taskReply(t, actor, text, intent);
    default: // ready or failed
      if (intent === "build" && t.state === "ready") return build(t, actor);
      if (intent === "cancel") return cancel(t, actor);
      if (intent === "retry") return plan(t, actor, true);
      return changeRequest(t, actor, text, e);
  }
}

/** A reply that adds to the request: it goes into the details and the plan is made again. */
async function changeRequest(t: SlackThread, actor: AuthUser, text: string, e: Pick<SlackEvent, "files">) {
  if (!text && !e.files?.length) return;
  const added = `\n\nAdded in Slack by ${actor.name}:\n${text}`;
  if (t.details.length + added.length > MAX_DETAILS) {
    await slack.post(t.channel, t.threadTs, "The request is getting too long for one task. Build this plan, then ask for the rest as a change or a new request.");
    return;
  }
  const shotKeys = [...t.shotKeys, ...(await saveShots(actor, e.files))].slice(0, MAX_SHOTS);
  await closePlanMessage(t, `Replaced by a new plan after ${actor.name}'s reply.`);
  const statusTs = await slack.post(t.channel, t.threadTs, `${LOADER} Got it. Updating the plan…`);
  await plan(await save(t, { details: t.details + added, shotKeys, statusTs }), actor, true);
}

async function build(t: SlackThread, actor: AuthUser) {
  if (t.state !== "ready" || !t.plan || !t.sessionId) return;
  try {
    const task = await create(actor, taskBody.parse({
      title: t.title, details: t.details, doneWhen: t.doneWhen || undefined, budgetCents: DEFAULT_BUDGET, shotKeys: t.shotKeys,
      plan: t.plan, planSessionId: t.sessionId, repo: t.repo ?? undefined,
    }));
    await closePlanMessage(t, `Started by ${actor.name}.`);
    const trouble = task.status === "attention" ? `\nBut it needs you first: ${task.note ?? "open it in the Hub."}` : "";
    const statusTs = trouble
      ? await slack.post(t.channel, t.threadTs, `Started task #${task.number}. ${link(taskUrl(task.id), "Open it in the Hub")}${trouble}`)
      : await slack.post(t.channel, t.threadTs, buildingLine(task));
    await save(t, { state: "started", taskId: task.id, lastNews: newsKey(t, task), statusTs });
  } catch (e) {
    await slack.post(t.channel, t.threadTs, `I couldn't start the task: ${said(e, "something went wrong.")}`);
  }
}

async function cancel(t: SlackThread, actor: AuthUser) {
  if (t.sessionId && t.state === "planning") await stopPlan(t.sessionId).catch(() => undefined);
  await save(t, { state: "cancelled" });
  await closePlanMessage(t, `Cancelled by ${actor.name}.`);
  await slack.post(t.channel, t.threadTs, "Cancelled. Nothing was changed.");
}

async function taskReply(t: SlackThread, actor: AuthUser, text: string, intent: ReturnType<typeof intentOf>) {
  const [task] = t.taskId ? await db().select().from(codingTasks).where(eq(codingTasks.id, t.taskId)) : [];
  if (!task) return;
  const open = link(taskUrl(task.id), "the task in the Hub");
  if (intent === "approve") return approveTask(t, actor, task, null);
  if (intent === "reject") return rejectTask(t, actor, task);
  if (intent === "cancel") {
    await slack.post(t.channel, t.threadTs, `To throw this task away, mention me with *reject* (or press *Reject* on the ready message). ${open}.`);
    return;
  }
  if (task.status === "live" || task.status === "rejected") {
    await slack.post(t.channel, t.threadTs, `This task is ${task.status === "live" ? "live" : "rejected"}, so it's closed. Mention me in a new message for more changes.`);
    return;
  }
  if (task.status === "working" || task.status === "checking" || task.status === "deploying") {
    await slack.post(t.channel, t.threadTs, "The AI is still on it. I'll post here when it's ready; mention me then to ask for changes.");
    return;
  }
  if (!text) return;
  try {
    await askForChanges(actor, task.id, text);
    await save(t, { lastNews: "working/" });
    await slack.post(t.channel, t.threadTs, "Got it. The AI is working on your change; I'll post here when it's ready to preview again.");
  } catch (e) {
    await slack.post(t.channel, t.threadTs, `I couldn't send that to the AI: ${said(e, "something went wrong.")} You can also do it in ${open}.`);
  }
}

/** Approve from Slack: updates the live database when the task adds to it, merges, then Vercel puts it live ("It's
 *  live" follows in the thread). `heads` = the commits on the button the admin pressed; null = a typed "approve". */
async function approveTask(t: SlackThread, actor: AuthUser, task: CodingTask, heads: Record<string, string> | null) {
  const open = link(taskUrl(task.id), "the task in the Hub");
  if (task.status !== "ready") {
    const why = task.status === "live" || task.status === "deploying" ? "It's already approved." : task.status === "rejected" ? "It was rejected." : "It isn't ready to approve yet.";
    await slack.post(t.channel, t.threadTs, `${why} ${open}.`);
    return false;
  }
  const now = approvalOf(task);
  try {
    await approve(actor, task.id, approveBody.parse({ heads: heads ?? now.heads }));
    const tables = now.databaseChange ? " The live database is updated." : "";
    await slack.post(t.channel, t.threadTs, `Approved by ${esc(actor.name)}.${tables} Merged; Vercel is putting it live, usually within a few minutes. I'll post here when it's live.`);
    return true;
  } catch (e) {
    await slack.post(t.channel, t.threadTs, `I couldn't approve it: ${said(e, "something went wrong.")} You can also do it in ${open}.`);
    return false;
  }
}

async function rejectTask(t: SlackThread, actor: AuthUser, task: CodingTask) {
  try {
    await reject(task.id);
    const tables = approvalOf(task).databaseChange ? " What it added to the test database was removed." : "";
    await slack.post(t.channel, t.threadTs, `Rejected by ${esc(actor.name)}. Nothing reached the live site; the AI's work was thrown away.${tables}`);
    return true;
  } catch (e) {
    await slack.post(t.channel, t.threadTs, `I couldn't reject it: ${said(e, "something went wrong.")} ${link(taskUrl(task.id), "Open it in the Hub")}.`);
    return false;
  }
}

/** The "Ready to preview" message: the summary, links and Approve / Reject (each asks to confirm). */
async function readyBlocks(t: SlackThread, task: CodingTask): Promise<slack.Block[]> {
  const preview = await previewLinkOf(task).catch(() => null);
  const { heads, databaseChange, cautions } = approvalOf(task);
  const summary = task.summary ? `\n${esc(task.summary.slice(0, 2500))}${task.summary.length > 2500 ? "…" : ""}` : "";
  const value = JSON.stringify({ t: t.id, h: heads, d: databaseChange });
  const own = task.targetRepo;
  const pull = task.repos.own?.pull?.url;
  const notes = [
    databaseChange && ":information_source: *It adds to the database* (for example a new table). Approve adds it to the live database too; Reject removes it from the test database.",
    ...cautions.map(c => `:warning: ${esc(c)}`),
  ].filter((x): x is string => Boolean(x));
  return [
    { type: "section", text: { type: "mrkdwn", text: `*${own ? `Ready to review (\`${esc(own)}\`)` : "Ready to preview"}:* ${esc(task.title)}${summary}`.slice(0, 3000) } },
    ...(own ? [{ type: "section", text: { type: "mrkdwn", text: `${preview ? `${link(preview.url, "Open preview")} (works for one hour) · ` : ""}${pull ? `${link(pull, "Open pull request")} · ` : ""}${link(taskUrl(task.id), "Open it in the Hub")}` } }] : []),
    // No sign-in for an hour; after that the Hub's task page makes a new link.
    ...(own ? [] : [{ type: "section", text: { type: "mrkdwn", text: `${preview ? `${link(preview.url, "Open preview")} (no sign-in, works for one hour) · ` : ""}${link(taskUrl(task.id), "Open it in the Hub")}` } }]),
    ...(notes.length ? [{ type: "context", elements: [{ type: "mrkdwn", text: notes.join("\n").slice(0, 3000) }] }] : []),
    {
      type: "actions",
      elements: [
        {
          type: "button", action_id: "coding_approve", style: "primary", value,
          text: { type: "plain_text", text: own ? "Approve and merge" : "Approve and put live" },
          confirm: {
            title: { type: "plain_text", text: own ? "Merge the pull request?" : "Put it on the live site?" },
            text: { type: "mrkdwn", text: own ? `Approving merges the pull request into ${esc(task.targetBranch ?? "main")} of ${esc(own)}.` : databaseChange ? "Approving adds this task's change to the live database, merges the code, and Vercel puts it live within a few minutes." : "Approving merges the code and Vercel puts it live within a few minutes." },
            confirm: { type: "plain_text", text: "Approve" },
            deny: { type: "plain_text", text: "Not yet" },
          },
        },
        {
          type: "button", action_id: "coding_reject", style: "danger", value,
          text: { type: "plain_text", text: "Reject" },
          confirm: {
            title: { type: "plain_text", text: "Reject this task?" },
            text: { type: "mrkdwn", text: own ? "The AI's work is thrown away and its pull request is closed." : "The AI's work is thrown away. Nothing reaches the live site." },
            confirm: { type: "plain_text", text: "Reject" },
            deny: { type: "plain_text", text: "Keep it" },
          },
        },
        ...(viaKohda(t.teamId) ? [askButton("changes", "Ask for changes", { t: t.id, l: "Ask for changes", q: ["What should change?"] })] : []),
      ],
    },
    { type: "context", elements: [{ type: "mrkdwn", text: "Or mention me in this thread to ask for changes." }] },
  ];
}

/** After a button worked: the same message, its buttons replaced by what happened. */
async function closeButtons(payload: Action, outcome: string) {
  const channel = payload.container?.channel_id;
  const ts = payload.container?.message_ts;
  if (!channel || !ts) return;
  const kept = (payload.message?.blocks ?? []).filter(b => (b as { type?: string }).type !== "actions");
  await slack.update(channel, ts, payload.message?.text ?? outcome, [...kept, { type: "context", elements: [{ type: "mrkdwn", text: outcome }] }]);
}

// ---- Buttons ------------------------------------------------------------------------------------------------

export async function handleAction(payload: Action) {
  if (payload.type !== "block_actions") return;
  const action = payload.actions?.[0];
  if (!action?.value || !payload.user?.id) return;
  if (action.action_id === "coding_approve" || action.action_id === "coding_reject") return taskAction(payload, action.action_id, action.value);
  if (action.action_id?.startsWith("kohda_")) return kohdaAction(payload, action.action_id, action.value);
  if (action.action_id?.startsWith("coding_repo_")) return repoAction(payload, action.value);
  if (action.action_id === "coding_answers") return answersAction(payload, action.value);
  if (!["coding_build", "coding_cancel"].includes(action.action_id ?? "")) return;
  const [t] = await db().select().from(slackThreads).where(eq(slackThreads.id, action.value));
  if (!t) return;
  const actor = await adminFor(payload.user.id);
  if (!actor) {
    await slack.post(t.channel, t.threadTs, NOT_ADMIN);
    return;
  }
  if (t.repo && actor.email !== t.requestedBy) return void (await slack.post(t.channel, t.threadTs, OWN_ONLY));
  await locked(t.id, row => (action.action_id === "coding_build" ? build(row, actor) : row.state === "ready" || row.state === "failed" ? cancel(row, actor) : Promise.resolve()));
}

async function repoAction(payload: Action, raw: string) {
  let value: { t: string; r: string };
  try {
    value = z.object({ t: z.string(), r: z.string().max(201) }).parse(JSON.parse(raw));
  } catch {
    return;
  }
  const [t] = await db().select().from(slackThreads).where(eq(slackThreads.id, value.t));
  if (!t || t.state !== "repo") return;
  const actor = await adminFor(payload.user!.id!);
  if (!actor || actor.email !== t.requestedBy) return void (await slack.post(t.channel, t.threadTs, actor ? OWN_ONLY : NOT_ADMIN));
  await closeButtons(payload, `${value.r === "hub" ? "SpaceMatch Hub" : `\`${esc(value.r)}\``}, picked by ${esc(actor.name)}.`);
  await locked(t.id, row => (row.state === "repo" ? useRepo(row, actor, value.r) : Promise.resolve()));
}

/** What someone wrote in one of the popups: answers to the plan's questions, a change to the plan, or to the finished work. */
async function answersAction(payload: Action, raw: string) {
  let value: { t: string; said: string };
  try {
    value = z.object({ t: z.string(), said: z.string().trim().min(1).max(MAX_DETAILS * 3) }).parse(JSON.parse(raw));
  } catch {
    return;
  }
  const [t] = await db().select().from(slackThreads).where(eq(slackThreads.id, value.t));
  if (!t || t.state === "chat") return;
  const actor = await adminFor(payload.user!.id!);
  if (!actor) return void (await slack.post(t.channel, t.threadTs, NOT_ADMIN));
  if (t.repo && actor.email !== t.requestedBy) return void (await slack.post(t.channel, t.threadTs, OWN_ONLY));
  const done = await locked(t.id, row => {
    if (row.state === "ready" || row.state === "failed") return changeRequest(row, actor, value.said, {});
    if (row.state === "started") return taskReply(row, actor, value.said, null); // never read as "approve"
    return slack.post(row.channel, row.threadTs, row.state === "cancelled" ? "This request was cancelled. Send me a new message to ask for something else." : "The plan is already being made again. I'll post it here.");
  });
  if (!done) await slack.post(t.channel, t.threadTs, BUSY);
}

const taskValue = z.object({ t: z.string(), h: approveBody.shape.heads, d: z.boolean().default(false) });

async function taskAction(payload: Action, id: "coding_approve" | "coding_reject", raw: string) {
  let value: z.infer<typeof taskValue>;
  try {
    value = taskValue.parse(JSON.parse(raw));
  } catch {
    return;
  }
  const [t] = await db().select().from(slackThreads).where(eq(slackThreads.id, value.t));
  if (!t?.taskId) return;
  const actor = await adminFor(payload.user!.id!);
  if (!actor) {
    await slack.post(t.channel, t.threadTs, NOT_ADMIN);
    return;
  }
  if (t.repo && actor.email !== t.requestedBy) return void (await slack.post(t.channel, t.threadTs, OWN_ONLY));
  await locked(t.id, async row => {
    const [task] = await db().select().from(codingTasks).where(eq(codingTasks.id, row.taskId!));
    if (!task) return;
    const done = id === "coding_approve"
      ? await approveTask(row, actor, task, value.h)
      : await rejectTask(row, actor, task);
    if (done) await closeButtons(payload, id === "coding_approve" ? `Approved by ${esc(actor.name)}.` : `Rejected by ${esc(actor.name)}.`);
  });
}

/** Kohda's buttons: Confirm / Cancel a change it proposed, or one of its suggested replies. Only the asker may press them. */
async function kohdaAction(payload: Action, id: string, value: string) {
  if (id.startsWith("kohda_open_")) return; // a link: Slack opened it
  let rowId = value;
  if (id.startsWith("kohda_reply_")) {
    try {
      rowId = String((JSON.parse(value) as { t?: unknown }).t ?? "");
    } catch {
      return;
    }
  }
  const [t] = await db().select().from(slackThreads).where(eq(slackThreads.id, rowId));
  if (!t || t.state !== "chat") return;
  if (payload.user!.id !== t.slackUser) {
    await slack.post(t.channel, t.threadTs, "Only the person who asked can press these: Kohda acts with their Hub account.");
    return;
  }
  const user = await hubUserFor(payload.user!.id!);
  if (!user) return void (await slack.post(t.channel, t.threadTs, NOT_USER));
  const where = { channel: payload.container?.channel_id, ts: payload.container?.message_ts, blocks: payload.message?.blocks };
  if (!(await locked(t.id, row => chatAction(row, user, id, value, where)))) await slack.post(t.channel, t.threadTs, BUSY);
}

// ---- Following plans (cron) and task news -------------------------------------------------------------------

async function postPlan(t: SlackThread, costCents: number) {
  const planTs = await slack.post(t.channel, t.threadTs, `Plan: ${t.title}`, planBlocks(t, t.plan!, costCents));
  await save(t, { planTs });
}

/** Threads of Kohda's bot whose plan or news never reached Slack: Kohda was down just then, or a Hub that doesn't know
 *  this bot yet (an older release on the same database) followed them. A day back at most. */
async function catchUp() {
  const recent = sql`now() - interval '1 day'`;
  const plans = await db().select({ id: slackThreads.id, teamId: slackThreads.teamId, sessionId: slackThreads.sessionId, file: slackThreads.planFile }).from(slackThreads)
    .where(and(like(slackThreads.teamId, `${kohdaTeam("")}%`), eq(slackThreads.state, "ready"), isNull(slackThreads.planTs), isNotNull(slackThreads.plan), gt(slackThreads.updatedAt, recent))).limit(10);
  for (const p of plans) {
    await withTeam(p.teamId, () => locked(p.id, async t => {
      if (t.state !== "ready" || !t.plan || t.planTs) return;
      const status = p.sessionId && p.file ? await planStatus(p.sessionId, p.file).catch(() => null) : null;
      await postPlan(t, status?.costCents ?? 0);
    })).catch(e => logger.warn("slack: late plan failed", { error: String(e).slice(0, 200) }));
  }
  const news = await db().select({ thread: slackThreads, task: codingTasks }).from(slackThreads).innerJoin(codingTasks, eq(codingTasks.id, slackThreads.taskId))
    .where(and(like(slackThreads.teamId, `${kohdaTeam("")}%`), eq(slackThreads.state, "started"), inArray(codingTasks.status, ["ready", "attention", "live"]), gt(codingTasks.updatedAt, recent))).limit(20);
  for (const n of news) await withTeam(n.thread.teamId, () => postNews(n.thread, n.task)).catch(e => logger.warn("slack: late news failed", { error: String(e).slice(0, 200) }));
}

async function followPlan(t: SlackThread) {
  if (!t.sessionId || !t.planFile) return;
  let s: Awaited<ReturnType<typeof planStatus>>;
  try {
    s = await planStatus(t.sessionId, t.planFile);
  } catch (e) {
    if (e instanceof HttpError && (e.status === 404 || e.status === 409)) {
      await save(t, { state: "failed", error: e.message });
      await slack.post(t.channel, t.threadTs, `The plan was lost: ${e.message} Mention me with *try again*.`);
    }
    return; // Anthropic hiccup: next run
  }
  if (s.stage === "ready" && s.plan) {
    await postPlan(await save(t, { state: "ready", plan: s.plan }), s.costCents);
    if (t.statusTs) await slack.update(t.channel, t.statusTs, `:white_check_mark: Plan ready (read ${s.filesRead} files, ${since(t.updatedAt)}). It's below: *Build it*, or mention me to change something.`);
    return;
  }
  if (s.stage === "failed") {
    await save(t, { state: "failed", error: s.error ?? "Planning failed." });
    await slack.post(t.channel, t.threadTs, `I couldn't finish the plan: ${s.error ?? "planning failed."}\nMention me with *try again*, or with more details.`);
    if (t.statusTs) await slack.update(t.channel, t.statusTs, ":x: Planning stopped.");
    return;
  }
  if (Date.now() - t.updatedAt.getTime() > PLAN_TIMEOUT_MS) {
    await stopPlan(t.sessionId).catch(() => undefined);
    await save(t, { state: "failed", error: "Planning took too long." });
    await slack.post(t.channel, t.threadTs, "Planning took longer than 25 minutes, so I stopped it. Mention me with *try again*, or make the request smaller.");
    return;
  }
  if (t.statusTs) await slack.update(t.channel, t.statusTs, `${LOADER} Planning (${since(t.updatedAt)}): ${s.note}${s.costCents ? ` · ${dollars(s.costCents)} so far` : ""}. I'll post the plan here.`);
}

/** Cron (with coding-sync): plans being written move on, and their progress shows in Slack. */
export async function syncSlackThreads() {
  // Each thread is updated with its own workspace's token.
  const rows = await db().select({ id: slackThreads.id, teamId: slackThreads.teamId }).from(slackThreads).where(eq(slackThreads.state, "planning")).limit(20);
  for (const r of rows) await withTeam(r.teamId, () => locked(r.id, t => (t.state === "planning" ? followPlan(t) : Promise.resolve()))).catch(e => logger.warn("slack: plan follow failed", { error: String(e).slice(0, 200) }));
  await catchUp();
  // Tasks being built: their status message shows the stage, the time and the spend so far.
  const building = await db().select({ teamId: slackThreads.teamId, channel: slackThreads.channel, statusTs: slackThreads.statusTs, task: codingTasks }).from(slackThreads)
    .innerJoin(codingTasks, eq(codingTasks.id, slackThreads.taskId))
    .where(and(eq(slackThreads.state, "started"), inArray(codingTasks.status, [...WORKING]))).limit(20);
  for (const b of building) if (b.statusTs) await withTeam(b.teamId, () => slack.update(b.channel, b.statusTs!, buildingLine(b.task))).catch(() => undefined);
  return { planning: rows.length, building: building.length };
}

/** A task from Slack needs a person, is ready, or is live: say so in its thread (once per change). */
async function taskNews(task: CodingTask) {
  const [t] = await db().select().from(slackThreads).where(eq(slackThreads.taskId, task.id));
  if (t) await withTeam(t.teamId, () => postNews(t, task));
}

/** What was last said about the task. Marked for Kohda's bot, so an older Hub release can't say it for this one. */
const newsKey = (t: Pick<SlackThread, "teamId">, task: Pick<CodingTask, "status" | "problem">) => `${viaKohda(t.teamId) ? "kohda:" : ""}${task.status}/${task.problem ?? ""}`;

async function postNews(t: SlackThread, task: CodingTask) {
  const key = newsKey(t, task);
  if (!t || t.lastNews === key) return;
  await save(t, { lastNews: key });
  const hub = link(taskUrl(task.id), "Open it in the Hub");
  // The building loader stops: what happened, and how long it took.
  const done: Record<string, string> = { ready: ":white_check_mark: Built", attention: ":warning: Stopped: it needs you", live: ":rocket: Live", rejected: ":wastebasket: Rejected" };
  if (t.statusTs && done[task.status]) await slack.update(t.channel, t.statusTs, `${done[task.status]} · *Task #${task.number}* (${since(task.createdAt)}${task.costCents ? `, ${dollars(task.costCents)}` : ""}) ${hub}`).catch(() => undefined);
  else if (t.statusTs && STAGE[task.status]) await slack.update(t.channel, t.statusTs, buildingLine(task)).catch(() => undefined);
  let sent: string | null | undefined;
  if (task.status === "ready") {
    sent = await slack.post(t.channel, t.threadTs, `${task.targetRepo ? "Ready to review" : "Ready to preview"}: ${task.title}`, await readyBlocks(t, task));
  } else if (task.status === "attention") {
    sent = await slack.post(t.channel, t.threadTs, `*Needs you:* ${esc(task.note ?? "the task stopped.")} ${hub}.${task.problem === "budget" ? " The budget can be raised there." : ""}`);
  } else if (task.status === "live") {
    sent = await slack.post(t.channel, t.threadTs, `*It's live* on the site: ${esc(task.title)}.`);
  }
  if (sent === null && viaKohda(t.teamId)) await save(t, { lastNews: t.lastNews }); // not said yet: catchUp tries again
}
onTaskNews(taskNews);
