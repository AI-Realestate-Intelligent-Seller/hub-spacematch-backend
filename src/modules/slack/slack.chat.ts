// Talking to Kohda, the Hub assistant, in Slack. A message to the bot is either a change to the Hub's software (the
// Coding desk flow, admins only, slack.flow.ts) or anything else: a question, a summary, a lookup, a task in the Hub.
// That goes to Kohda as the Hub user behind the Slack account (matched by email), with that person's own access.
//
// While Kohda works, the bot's message shows a loader and what it's doing ("Checked Emails…"), then becomes the answer.
// Changes Kohda proposes get Confirm / Cancel buttons; its reply buttons become Slack buttons.
//
// Kohda's lookups call the Hub API with the person's sign-in. There's no browser here, so each answer gets a short
// sign-in session of theirs, deleted as soon as the answer is done.
import { eq } from "drizzle-orm";
import { serializeSignedCookie } from "better-call";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { generateJson } from "../../integrations/gemini/gemini.client.js";
import { HttpError } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { kohdaAs, kohdaEnabled, type KohdaEvent } from "../assistant/kohda.client.js";
import { saveUpload } from "../assistant/assistant.uploads.js";
import { getAuth } from "../auth/auth.js";
import * as slack from "./slack.client.js";
import { type SlackThread, slackThreads } from "./slack.model.js";
import { currentTeam } from "./slack.team.js";

export type HubUser = { id: string; email: string; name: string; role: string };
type Button = { label: string; kind: "reply" | "open" | "copy" | "text" | "email"; value: string };
type Reply = { role: "assistant"; text: string; steps: string[]; buttons?: Button[]; sources?: { title: string; url: string }[]; images?: { name: string }[];
  references?: { n: number; title: string; url?: string }[];
  coding?: ({ kind: "plan"; title: string } | { kind: "task"; id: string; number?: number; title: string })[] };
type Thread = { id: string; title: string; messages: (Reply | { role: "user" })[]; pending: { id: string; label: string; summary: string; fields: [string, string][] }[] };

const db = () => getOrm();
const LOADER = ":hourglass_flowing_sand:";
const MAX_FILE = 20 * 1024 ** 2;

// ---- Which way a new message goes -------------------------------------------------------------------------

const CODE_PREFIX = /^(feature|bug|fix|code|build|change request)\s*[:-]/i;
const CHAT_PREFIX = /^(ask|question|q)\s*[:-]/i;
/** Without Gemini: words that say "change the software". */
const CODE_WORDS = /\b(add|build|create|change|fix|remove|rename|move|redesign|implement)\b.{0,60}\b(feature|button|page|screen|field|column|tab|menu|form|bug|layout|dashboard|filter|dropdown|modal|section|app|hub|admin panel)\b/i;

/** "code": a change to the Hub's software (Coding desk) · "chat": anything else (Kohda). */
export async function kindOf(text: string): Promise<"code" | "chat"> {
  if (CODE_PREFIX.test(text)) return "code";
  if (CHAT_PREFIX.test(text)) return "chat";
  try {
    const r = await generateJson({
      model: config.voiceFill.model,
      fallbacks: config.voiceFill.fallbackModels,
      system: [
        "Classify a Slack message sent to the bot of a real-estate team's web app (the Hub).",
        '"code": the person asks to change the app itself: a new feature, a bug fix, a different page, button, field, layout or behavior.',
        '"chat": anything else: questions, summaries (e.g. of emails, leads, listings), lookups, writing help, doing something in the app with its existing features, greetings.',
        'When unsure, answer "chat".',
      ].join("\n"),
      user: text.slice(0, 4000),
      schema: { type: "object", properties: { kind: { type: "string", enum: ["code", "chat"] } }, required: ["kind"] },
    });
    return r.kind === "code" ? "code" : "chat";
  } catch (e) {
    logger.info("slack: message kind guessed without Gemini", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    return CODE_WORDS.test(text) ? "code" : "chat";
  }
}

export const stripPrefix = (text: string) => text.replace(CHAT_PREFIX, "").replace(CODE_PREFIX, "").trim();

// ---- Markdown → Slack -------------------------------------------------------------------------------------

/** A Markdown table as aligned columns (Slack has no tables), for a ``` block. */
function plainTable(lines: string[]): string {
  const rows = lines.filter(l => !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l))
    .map(l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim().replace(/\*\*|__|`/g, "")));
  const widths = rows[0]?.map((_, c) => Math.min(40, Math.max(...rows.map(r => (r[c] ?? "").length)))) ?? [];
  return rows.map(r => widths.map((w, c) => (r[c] ?? "").slice(0, 40).padEnd(w)).join("  ").trimEnd()).join("\n");
}

/** Kohda writes Markdown; Slack has its own "mrkdwn": *bold*, _italic_, `code`, ``` blocks, <url|links>. Slack has no
 * font sizes or tables: headings become bold lines and tables aligned text in a code block. */
export function toMrkdwn(md: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const out: string[] = [];
  const lines = md.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) code.push(lines[i]!);
      out.push(`\`\`\`${esc(code.join("\n"))}\`\`\``);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const table: string[] = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!); i++) table.push(lines[i]!);
      i--;
      out.push(`\`\`\`${esc(plainTable(table))}\`\`\``);
      continue;
    }
    // Inline code is kept as it is; everything else is converted.
    const parts = line.split(/(`[^`]+`)/g);
    out.push(parts.map(part => part.startsWith("`") && part.endsWith("`") && part.length > 2 ? esc(part) : esc(part)
      .replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/)[^\s)]+)\)/g, (_m, label: string, url: string) => `<${hubLink(url.replace(/&amp;/g, "&"))}|${label}>`)
      .replace(/^#{1,6}\s+(.+)$/, (_m, h: string) => `\u0001${h.replace(/\*\*/g, "")}\u0001`)
      .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/, "──────────")
      .replace(/^(\s*)[-*]\s+/, "$1•  ")
      .replace(/\*\*(.+?)\*\*/g, "\u0001$1\u0001")
      .replace(/__(.+?)__/g, "\u0001$1\u0001")
      .replace(/(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])/g, "_$1_")
      .replace(/~~(.+?)~~/g, "~$1~")
      .replace(/\u0001/g, "*")).join(""));
  }
  return out.join("\n");
}

/** Slack takes at most 3000 characters a section. */
function sections(text: string): slack.Block[] {
  const out: slack.Block[] = [];
  let piece = "";
  for (const para of text.split(/\n(?=\S)|\n\n/)) {
    if (piece && piece.length + para.length + 1 > 2900) {
      out.push({ type: "section", text: { type: "mrkdwn", text: piece } });
      piece = "";
    }
    piece = piece ? `${piece}\n${para}` : para.slice(0, 2900);
  }
  if (piece.trim()) out.push({ type: "section", text: { type: "mrkdwn", text: piece } });
  return out.slice(0, 40);
}

const hubLink = (value: string) => (value.startsWith("/") ? `${config.appUrl}${value}` : value);

/** The answer as Slack blocks: the words, its sources, images, and its buttons. */
export function answerBlocks(row: Pick<SlackThread, "id">, reply: Reply): slack.Block[] {
  const blocks = sections(toMrkdwn(reply.text || "Done."));
  const extra: string[] = [];
  if (reply.sources?.length) extra.push(`Sources: ${reply.sources.slice(0, 6).map(s => `<${s.url}|${s.title.replace(/[<>|]/g, "")}>`).join(" · ")}`);
  // Hub knowledge Kohda cited ([S1]…): a link only when the Hub has a page for it.
  if (reply.references?.length) extra.push(`From the Hub: ${reply.references.slice(0, 6).map(r => (r.url ? `<${hubLink(r.url)}|[S${r.n}] ${r.title.replace(/[<>|]/g, "")}>` : `[S${r.n}] ${r.title.replace(/[<>|]/g, "")}`)).join(" · ")}`);
  if (reply.images?.length) extra.push(`Made ${reply.images.length === 1 ? "an image" : `${reply.images.length} images`}: <${config.appUrl}|open Kohda in the Hub> to see and download.`);
  // The Hub chat follows a plan or task live under the reply; Slack can't, so it gets the place to follow it.
  for (const w of reply.coding ?? []) {
    extra.push(w.kind === "task"
      ? `:hourglass_flowing_sand: Follow task #${w.number ?? ""} live: <${config.appUrl}/admin-panel/coding/${w.id}|open it on the Coding desk>. It's ready when it says *Ready to preview*.`
      : `:hourglass_flowing_sand: Planning${w.title ? ` "${w.title.replace(/[<>|]/g, "")}"` : ""}: it usually takes a few minutes. Ask me "is the plan ready?" here, or ask in Kohda in the Hub, where the plan shows up by itself.`);
  }
  if (extra.length) blocks.push({ type: "context", elements: extra.map(text => ({ type: "mrkdwn", text: text.slice(0, 2900) })) });
  const buttons = (reply.buttons ?? []).slice(0, 10);
  const shown = buttons.flatMap((b, i): slack.Block[] => {
    const label = { type: "plain_text", text: b.label.slice(0, 75) };
    if (b.kind === "reply") return [{ type: "button", action_id: `kohda_reply_${i}`, text: label, value: JSON.stringify({ t: row.id, v: b.value.slice(0, 1500) }) }];
    if (b.kind === "open" && /^(\/|https:\/\/)/.test(b.value)) return [{ type: "button", action_id: `kohda_open_${i}`, text: label, url: hubLink(b.value) }];
    return [];
  });
  if (shown.length) blocks.push({ type: "actions", elements: shown });
  const plain = buttons.filter(b => b.kind === "copy" || b.kind === "text" || b.kind === "email");
  if (plain.length) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: plain.map(b => `*${b.label}:* ${b.value}`).join("\n").slice(0, 2900) }] });
  return blocks;
}

function pendingBlocks(row: Pick<SlackThread, "id">, pending: Thread["pending"]): slack.Block[] {
  const lines = pending.map(p => `*${p.summary}*${p.fields.length ? `\n${p.fields.slice(0, 8).map(([k, v]) => `${k}: ${String(v).slice(0, 200)}`).join("\n")}` : ""}`);
  return [
    { type: "section", text: { type: "mrkdwn", text: `:raised_hand: *Waiting for your OK*\n${lines.join("\n\n")}`.slice(0, 2900) } },
    {
      type: "actions",
      elements: [
        { type: "button", action_id: "kohda_confirm", style: "primary", text: { type: "plain_text", text: pending.length > 1 ? "Confirm all" : "Confirm" }, value: row.id },
        { type: "button", action_id: "kohda_cancel", text: { type: "plain_text", text: "Cancel" }, value: row.id },
      ],
    },
  ];
}

// ---- Asking Kohda -----------------------------------------------------------------------------------------

/** A direct message (Slack ids starting with D) is private; anything else may be read by others in the channel. */
export const slackChannelKind = (channel: string): "slack_dm" | "slack_channel" => (channel.startsWith("D") ? "slack_dm" : "slack_channel");

/** A sign-in of theirs for Kohda's lookups, removed afterwards. */
async function asUser<T>(user: HubUser, channel: string, run: (who: Parameters<typeof kohdaAs>[0]) => Promise<T>): Promise<T> {
  const ctx = await getAuth("hub").$context;
  const session = await ctx.internalAdapter.createSession(user.id);
  try {
    const cookie = (await serializeSignedCookie(ctx.authCookies.sessionToken.name, session.token, ctx.secret, ctx.authCookies.sessionToken.attributes)).split(";")[0]!;
    return await run({ user, forward: { cookie }, channel: slackChannelKind(channel) });
  } finally {
    await ctx.internalAdapter.deleteSession(session.token).catch(() => undefined);
  }
}

/** Updates the "working" message as Kohda goes (at most every 2 s: Slack's rate limits). */
function progress(channel: string, ts: string | null) {
  let last = 0;
  let shown = "";
  let pending: ReturnType<typeof setTimeout> | null = null;
  let label = "Thinking…";
  const flush = () => {
    pending = null;
    if (!ts || label === shown) return;
    shown = label;
    last = Date.now();
    void slack.update(channel, ts, `${LOADER} ${label}`);
  };
  return {
    onEvent(e: KohdaEvent) {
      if (e.type === "steps" && e.steps.length) label = e.steps[e.steps.length - 1]!.replace(/^[✓✗]\s*/, "");
      else if (e.type === "text") label = "Writing the answer…";
      else return;
      if (pending) return;
      pending = setTimeout(flush, Math.max(0, 2000 - (Date.now() - last)));
    },
    stop() {
      if (pending) clearTimeout(pending);
    },
  };
}

async function save(t: SlackThread, patch: Partial<typeof slackThreads.$inferInsert>) {
  const [row] = await db().update(slackThreads).set({ ...patch, updatedAt: new Date() }).where(eq(slackThreads.id, t.id)).returning();
  return row ?? t;
}

/** Images posted with the message, as Kohda attachments (the person's own chat uploads). */
async function attachmentsOf(user: HubUser, files: slack.SlackFile[] = []) {
  if (!config.storage.isConfigured) return [];
  const out: { id: string; name: string; mimeType: string; size: number }[] = [];
  for (const f of files.slice(0, 5)) {
    if ((f.size ?? 0) > MAX_FILE) continue;
    const body = await slack.download(f);
    if (!body) continue;
    const saved = await saveUpload(user, { name: f.name ?? "image", mimeType: f.mimetype ?? "image/png" }, new Blob([new Uint8Array(body)]).stream()).catch(() => null);
    if (saved) out.push(saved);
  }
  return out;
}

const failure = (e: unknown) => (e instanceof HttpError ? e.message : "something went wrong.");

/** One turn with Kohda: the loader message becomes the answer; changes to confirm get their own message. */
async function turn(row: SlackThread, user: HubUser, run: (who: Parameters<typeof kohdaAs>[0], onEvent: (e: KohdaEvent) => void) => Promise<Thread>) {
  const statusTs = await slack.post(row.channel, row.threadTs, `${LOADER} Thinking…`);
  const live = progress(row.channel, statusTs);
  try {
    const thread = await asUser(user, row.channel, who => run(who, e => live.onEvent(e)));
    live.stop();
    const reply = [...thread.messages].reverse().find((m): m is Reply => m.role === "assistant");
    const blocks = answerBlocks(row, reply ?? { role: "assistant", text: "", steps: [] });
    const text = (reply?.text || "Done.").slice(0, 300);
    if (statusTs) await slack.update(row.channel, statusTs, text, blocks);
    else await slack.post(row.channel, row.threadTs, text, blocks);
    if (thread.pending.length) await slack.post(row.channel, row.threadTs, "Waiting for your OK", pendingBlocks(row, thread.pending));
    if (thread.id !== row.kohdaThreadId) await save(row, { kohdaThreadId: thread.id });
  } catch (e) {
    live.stop();
    logger.warn("slack: Kohda answer failed", { error: String((e as Error)?.message ?? e).slice(0, 300) });
    const text = `:warning: I couldn't answer: ${failure(e)}`;
    if (statusTs) await slack.update(row.channel, statusTs, text);
    else await slack.post(row.channel, row.threadTs, text);
    // A chat Kohda no longer has (deleted in the Hub): the next message starts a new one.
    if (e instanceof HttpError && e.status === 404) await save(row, { kohdaThreadId: null });
  }
}

const NO_KOHDA = "The Hub assistant isn't connected, so I can only take requests to change the Hub here (admins). Ask the admin to set up Kohda.";

/** A new conversation in Slack (a mention or a DM): its row, or null (Kohda isn't set up, or the message came twice). */
export async function startChat(user: HubUser, e: { channel: string; user: string }, root: string, text: string) {
  if (!kohdaEnabled()) {
    await slack.post(e.channel, root, NO_KOHDA);
    return null;
  }
  const [row] = await db().insert(slackThreads).values({
    id: newId(), teamId: currentTeam(), channel: e.channel, threadTs: root, requestedBy: user.email, slackUser: e.user,
    title: text.slice(0, 80) || "Conversation", details: "", state: "chat",
  }).onConflictDoNothing().returning();
  return row ?? null;
}

/** A message in a Kohda conversation thread. */
export async function chatReply(row: SlackThread, user: HubUser, text: string, files?: slack.SlackFile[]) {
  if (!kohdaEnabled()) return void (await slack.post(row.channel, row.threadTs, NO_KOHDA));
  const attachments = await attachmentsOf(user, files);
  const question = text || (attachments.length ? "Here's a file." : "");
  if (!question) return;
  await turn(row, user, (who, onEvent) =>
    kohdaAs<Thread>(who, "POST", "/ask", { text: question.slice(0, 4000), ...(row.kohdaThreadId ? { threadId: row.kohdaThreadId } : {}), ...(attachments.length ? { attachments } : {}) }, onEvent));
}

/** Confirm / Cancel on a change Kohda proposed, or one of its reply buttons. */
export async function chatAction(row: SlackThread, user: HubUser, actionId: string, value: string, message?: { channel?: string; ts?: string; text?: string }) {
  if (!row.kohdaThreadId) return;
  const close = async (outcome: string) => {
    if (message?.channel && message.ts) await slack.update(message.channel, message.ts, outcome, [{ type: "section", text: { type: "mrkdwn", text: outcome } }]);
  };
  if (actionId === "kohda_confirm") {
    await close(`:white_check_mark: Confirmed by ${user.name}.`);
    return turn(row, user, (who, onEvent) => kohdaAs<Thread>(who, "POST", `/threads/${encodeURIComponent(row.kohdaThreadId!)}/confirm`, undefined, onEvent));
  }
  if (actionId === "kohda_cancel") {
    try {
      await asUser(user, row.channel, who => kohdaAs(who, "POST", `/threads/${encodeURIComponent(row.kohdaThreadId!)}/cancel`));
      await close(`Cancelled by ${user.name}. Nothing was changed.`);
    } catch (e) {
      await slack.post(row.channel, row.threadTs, `:warning: Couldn't cancel: ${failure(e)}`);
    }
    return;
  }
  if (actionId.startsWith("kohda_reply_")) {
    const said = (() => { try { return String((JSON.parse(value) as { v?: unknown }).v ?? ""); } catch { return ""; } })();
    if (!said) return;
    await slack.post(row.channel, row.threadTs, `_${user.name}: ${said.slice(0, 300)}_`);
    return chatReply(row, user, said);
  }
}
