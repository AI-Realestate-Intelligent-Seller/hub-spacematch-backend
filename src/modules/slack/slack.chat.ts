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
import { readUpload, saveUpload } from "../assistant/assistant.uploads.js";
import { getAuth } from "../auth/auth.js";
import * as slack from "./slack.client.js";
import { type SlackThread, slackThreads } from "./slack.model.js";
import { currentTeam } from "./slack.team.js";

export type HubUser = { id: string; email: string; name: string; role: string };
type Button = { label: string; kind: "reply" | "open" | "copy" | "text" | "email"; value: string };
type Reply = { role: "assistant"; text: string; steps: string[]; buttons?: Button[]; sources?: { title: string; url: string }[]; images?: { id?: string; name: string; mimeType?: string }[]; files?: { id?: string; name: string; mimeType?: string }[];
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

const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DASHES = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** A Markdown table as Slack's own table block (Slack takes one a message: 100 rows, 20 columns). */
export function tableBlock(lines: string[]): slack.Block {
  const rows = lines.filter(l => !TABLE_DASHES.test(l))
    .map(l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim().replace(/\*\*|__|`/g, "")))
    .slice(0, 100);
  const cols = Math.min(20, Math.max(...rows.map(r => r.length)));
  return {
    type: "table",
    rows: rows.map(r => Array.from({ length: cols }, (_, c) => ({ type: "raw_text", text: (r[c] ?? "").slice(0, 300) || "–" }))),
  };
}

/** Kohda's words as blocks. rich: the first table is a real Slack table and "---" a divider line; otherwise (or when
 * Slack refuses those) everything is text, tables as aligned columns. */
export function textBlocks(md: string, rich = true): slack.Block[] {
  if (!rich) return sections(toMrkdwn(md));
  const out: slack.Block[] = [];
  let text: string[] = [];
  let fence = false;
  let tabled = false;
  const flush = () => {
    if (text.join("").trim()) out.push(...sections(toMrkdwn(text.join("\n"))));
    text = [];
  };
  const lines = md.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) fence = !fence;
    if (!fence && RULE.test(line)) {
      flush();
      if (out.length && out[out.length - 1]!.type !== "divider") out.push({ type: "divider" });
      continue;
    }
    if (!fence && !tabled && TABLE_ROW.test(line) && TABLE_DASHES.test(lines[i + 1] ?? "")) {
      const table: string[] = [];
      for (; i < lines.length && TABLE_ROW.test(lines[i]!); i++) table.push(lines[i]!);
      i--;
      flush();
      out.push(tableBlock(table));
      tabled = true;
      continue;
    }
    text.push(line);
  }
  flush();
  while (out[out.length - 1]?.type === "divider") out.pop();
  return out.slice(0, 45);
}

const hubLink = (value: string) => (value.startsWith("/") ? `${config.appUrl}${value}` : value);

/** The answer as Slack blocks: the words, its sources, images, and its buttons. */
export function answerBlocks(row: Pick<SlackThread, "id">, reply: Reply, rich = true): slack.Block[] {
  const blocks = textBlocks(reply.text || "Done.", rich);
  const extra: string[] = [];
  if (reply.sources?.length) extra.push(`Sources: ${reply.sources.slice(0, 6).map(s => `<${s.url}|${s.title.replace(/[<>|]/g, "")}>`).join(" · ")}`);
  // Hub knowledge Kohda cited ([S1]…): a link only when the Hub has a page for it.
  if (reply.references?.length) extra.push(`From the Hub: ${reply.references.slice(0, 6).map(r => (r.url ? `<${hubLink(r.url)}|[S${r.n}] ${r.title.replace(/[<>|]/g, "")}>` : `[S${r.n}] ${r.title.replace(/[<>|]/g, "")}`)).join(" · ")}`);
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
  // The first choice stands out (green); five a row, so they don't squeeze onto one line.
  if (shown[0]) shown[0] = { ...shown[0], style: "primary" };
  for (let i = 0; i < shown.length; i += 5) blocks.push({ type: "actions", elements: shown.slice(i, i + 5) });
  const plain = buttons.filter(b => b.kind === "copy" || b.kind === "text" || b.kind === "email");
  if (plain.length) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: plain.map(b => `*${b.label}:* ${b.value}`).join("\n").slice(0, 2900) }] });
  return blocks;
}

/** Changes that can't be taken back get a red button and an "are you sure?" popup. */
const RISKY = /\b(delete|remove|cancel|archive|send|email|mail|text|sms|pay|charge|refund|publish|post|deactivate|disconnect)\b/i;

/** Changes Kohda proposed, as an approval card: what it is, its details side by side, Approve / Reject. */
export function pendingBlocks(row: Pick<SlackThread, "id">, pending: Thread["pending"]): slack.Block[] {
  const many = pending.length > 1;
  const blocks: slack.Block[] = [
    { type: "header", text: { type: "plain_text", text: many ? `${pending.length} changes need your OK` : "Needs your OK" } },
  ];
  for (const p of pending.slice(0, 10)) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: `*${toMrkdwn(p.label || p.summary).replace(/\*/g, "")}*${p.label && p.summary && p.summary !== p.label ? `\n${toMrkdwn(p.summary)}` : ""}`.slice(0, 2900) } });
    const fields = p.fields.slice(0, 10).map(([k, v]) => ({ type: "mrkdwn", text: `*${k.replace(/\*/g, "")}*\n${toMrkdwn(String(v)) || "–"}`.slice(0, 1900) }));
    if (fields.length) blocks.push({ type: "section", fields });
  }
  const risky = pending.some(p => RISKY.test(`${p.label} ${p.summary}`));
  const approve: slack.Block = {
    type: "button", action_id: "kohda_confirm", style: risky ? "danger" : "primary", value: row.id,
    text: { type: "plain_text", text: many ? "Approve all" : "Approve" },
  };
  if (risky) {
    approve.confirm = {
      title: { type: "plain_text", text: "Are you sure?" },
      text: { type: "mrkdwn", text: `This can't be undone:\n${pending.map(p => `•  ${toMrkdwn(p.label || p.summary).replace(/\*/g, "")}`).join("\n")}`.slice(0, 300) },
      confirm: { type: "plain_text", text: "Yes, do it" },
      deny: { type: "plain_text", text: "Not yet" },
      style: "danger",
    };
  }
  blocks.push({ type: "actions", elements: [approve, { type: "button", action_id: "kohda_cancel", value: row.id, text: { type: "plain_text", text: "Reject" } }] });
  return blocks;
}

/** The card after a click: its details stay, the buttons become who decided and when. */
export function decidedBlocks(blocks: slack.Block[] | undefined, outcome: string): slack.Block[] {
  const kept = (blocks ?? []).filter(b => b.type !== "actions");
  return [...kept, { type: "context", elements: [{ type: "mrkdwn", text: outcome }] }];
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
    // Where it's asked, for the Hub's own checks too (a connect link is never made in a shared channel).
    const kind = slackChannelKind(channel);
    const team = currentTeam();
    return await run({ user, forward: { cookie, "x-hub-channel": kind, ...(team ? { "x-hub-slack-team": team } : {}) }, channel: kind });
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

/** The 👀 / ✅ / ⚠️ on the person's message (skipped when the app wasn't given reactions:write). */
async function mark(channel: string, ts: string | undefined, from: string | null, to: string) {
  if (!ts) return;
  if (from) await slack.react(channel, ts, from, true).catch(() => undefined);
  await slack.react(channel, ts, to).catch(() => undefined);
}

/** Pictures Kohda made, posted into the thread (the Hub link only if Slack won't take them). */
/** Images, audio and sandbox files Kohda made, uploaded into the thread (the Hub chat shows them too). */
async function postImages(row: SlackThread, user: HubUser, images: NonNullable<Reply["images"]>, kind: "image" | "file" = "image") {
  let missed = 0;
  for (const img of images.slice(0, 5)) {
    try {
      if (!img.id || !config.storage.isConfigured) throw new Error("no file");
      const { body } = await readUpload(user, img.id, { maxBytes: MAX_FILE, ...(kind === "image" ? { types: /^image\// } : {}), what: kind });
      if (!(await slack.uploadToThread(row.channel, row.threadTs, { name: img.name || (kind === "image" ? "image.png" : "file"), bytes: body, title: img.name }))) missed++;
    } catch {
      missed++;
    }
  }
  if (missed) await slack.post(row.channel, row.threadTs, `Made ${missed === 1 ? `a${kind === "image" ? "n image" : " file"}` : `${missed} ${kind}s`}: <${config.appUrl}|open Kohda in the Hub> to see and download.`);
}

/** One turn with Kohda: the loader message becomes the answer; changes to confirm get their own message.
 * msgTs: the person's message, which gets 👀 while Kohda works, then ✅ or ⚠️. */
async function turn(row: SlackThread, user: HubUser, run: (who: Parameters<typeof kohdaAs>[0], onEvent: (e: KohdaEvent) => void) => Promise<Thread>, msgTs?: string) {
  await mark(row.channel, msgTs, null, "eyes");
  const statusTs = await slack.post(row.channel, row.threadTs, `${LOADER} Thinking…`);
  const live = progress(row.channel, statusTs);
  try {
    const thread = await asUser(user, row.channel, who => run(who, e => live.onEvent(e)));
    live.stop();
    const reply = [...thread.messages].reverse().find((m): m is Reply => m.role === "assistant") ?? { role: "assistant", text: "", steps: [] };
    const text = (reply.text || "Done.").slice(0, 300);
    // Rich blocks first; if Slack refuses them (a table it doesn't like), the same answer as plain text.
    const shown = statusTs ? await slack.update(row.channel, statusTs, text, answerBlocks(row, reply)) : !!(await slack.post(row.channel, row.threadTs, text, answerBlocks(row, reply)));
    if (!shown) {
      if (statusTs) await slack.update(row.channel, statusTs, text, answerBlocks(row, reply, false));
      else await slack.post(row.channel, row.threadTs, text, answerBlocks(row, reply, false));
    }
    if (reply.images?.length) await postImages(row, user, reply.images);
    if (reply.files?.length) await postImages(row, user, reply.files, "file");
    if (thread.pending.length) await slack.post(row.channel, row.threadTs, "Waiting for your OK", pendingBlocks(row, thread.pending));
    if (thread.id !== row.kohdaThreadId) await save(row, { kohdaThreadId: thread.id });
    await mark(row.channel, msgTs, "eyes", "white_check_mark");
  } catch (e) {
    live.stop();
    logger.warn("slack: Kohda answer failed", { error: String((e as Error)?.message ?? e).slice(0, 300) });
    const text = `:warning: I couldn't answer: ${failure(e)}`;
    if (statusTs) await slack.update(row.channel, statusTs, text);
    else await slack.post(row.channel, row.threadTs, text);
    await mark(row.channel, msgTs, "eyes", "warning");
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
export async function chatReply(row: SlackThread, user: HubUser, text: string, files?: slack.SlackFile[], msgTs?: string) {
  if (!kohdaEnabled()) return void (await slack.post(row.channel, row.threadTs, NO_KOHDA));
  const attachments = await attachmentsOf(user, files);
  const question = text || (attachments.length ? "Here's a file." : "");
  if (!question) return;
  await turn(row, user, (who, onEvent) =>
    kohdaAs<Thread>(who, "POST", "/ask", { text: question.slice(0, 4000), ...(row.kohdaThreadId ? { threadId: row.kohdaThreadId } : {}), ...(attachments.length ? { attachments } : {}) }, onEvent), msgTs);
}

/** Confirm / Cancel on a change Kohda proposed, or one of its reply buttons. */
export async function chatAction(row: SlackThread, user: HubUser, actionId: string, value: string, message?: { channel?: string; ts?: string; text?: string; blocks?: slack.Block[] }) {
  if (!row.kohdaThreadId) return;
  const when = () => `<!date^${Math.floor(Date.now() / 1000)}^{time}|${new Date().toISOString().slice(11, 16)} UTC>`;
  const close = async (outcome: string) => {
    if (message?.channel && message.ts) await slack.update(message.channel, message.ts, outcome.replace(/<[^>]+>/g, "").trim(), decidedBlocks(message.blocks, outcome));
  };
  if (actionId === "kohda_confirm") {
    await close(`:white_check_mark: Approved by *${user.name}* · ${when()}`);
    return turn(row, user, (who, onEvent) => kohdaAs<Thread>(who, "POST", `/threads/${encodeURIComponent(row.kohdaThreadId!)}/confirm`, undefined, onEvent));
  }
  if (actionId === "kohda_cancel") {
    try {
      await asUser(user, row.channel, who => kohdaAs(who, "POST", `/threads/${encodeURIComponent(row.kohdaThreadId!)}/cancel`));
      await close(`:x: Rejected by *${user.name}* · ${when()}. Nothing was changed.`);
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
