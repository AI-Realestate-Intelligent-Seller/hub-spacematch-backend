// The Slack Web API calls the Coding desk needs, with the bot token (SLACK_BOT_TOKEN).
import { config } from "../../config/index.js";
import { logger } from "../../utils/logger.js";

type Json = Record<string, unknown>;
export type Block = Json;

async function call<T extends Json>(method: string, body: Json, form = false): Promise<T & { ok: boolean; error?: string }> {
  if (!config.slack.botToken) return { ok: false, error: "not_configured" } as T & { ok: boolean; error?: string };
  try {
    const res = await fetch(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.slack.botToken}`,
        "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json; charset=utf-8",
      },
      body: form ? new URLSearchParams(body as Record<string, string>) : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))) as T & { ok: boolean; error?: string };
    if (!data.ok) logger.warn("slack: API call failed", { method, error: data.error });
    return data;
  } catch (e) {
    logger.warn("slack: API unreachable", { method, error: String(e).slice(0, 200) });
    return { ok: false, error: "unreachable" } as T & { ok: boolean; error?: string };
  }
}

/** Posts in a thread; returns the message's ts. `text` is also the notification / fallback text. */
export async function post(channel: string, threadTs: string, text: string, blocks?: Block[]) {
  const r = await call<{ ts?: string }>("chat.postMessage", { channel, thread_ts: threadTs, text, unfurl_links: false, ...(blocks ? { blocks } : {}) });
  return r.ok ? (r.ts ?? null) : null;
}

export async function update(channel: string, ts: string, text: string, blocks?: Block[]) {
  await call("chat.update", { channel, ts, text, blocks: blocks ?? [] });
}

/** A direct message to the Slack user with this email (needs users:read.email, im:write, chat:write).
 *  `reason` is Slack's error (not_configured, users_not_found, missing_scope, …). */
export async function dmByEmail(email: string, text: string, blocks?: Block[]): Promise<{ ok: true } | { ok: false; reason: string }> {
  const who = await call<{ user?: { id?: string } }>("users.lookupByEmail", { email }, true);
  if (!who.ok || !who.user?.id) return { ok: false, reason: who.error ?? "users_not_found" };
  const im = await call<{ channel?: { id?: string } }>("conversations.open", { users: who.user.id });
  if (!im.ok || !im.channel?.id) return { ok: false, reason: im.error ?? "no_channel" };
  const sent = await call("chat.postMessage", { channel: im.channel.id, text, unfurl_links: false, ...(blocks ? { blocks } : {}) });
  return sent.ok ? { ok: true } : { ok: false, reason: sent.error ?? "post_failed" };
}

let botUser: Promise<string | null> | undefined;
/** The bot's own user id (to recognise mentions of it). */
export function botUserId() {
  botUser ??= call<{ user_id?: string }>("auth.test", {}).then(r => r.user_id ?? null);
  return botUser.then(id => {
    if (!id) botUser = undefined; // try again next time
    return id;
  });
}

/** The email on a Slack user's profile (needs users:read.email). */
export async function emailOf(user: string) {
  const r = await call<{ user?: { profile?: { email?: string }; is_bot?: boolean } }>("users.info", { user }, true);
  return r.user?.is_bot ? null : (r.user?.profile?.email?.toLowerCase() ?? null);
}

/** Earlier messages of a thread (oldest first), up to `before` (not included). */
export async function threadMessages(channel: string, threadTs: string, before: string) {
  const r = await call<{ messages?: { user?: string; bot_id?: string; text?: string; ts?: string }[] }>("conversations.replies", { channel, ts: threadTs, limit: "30" }, true);
  return (r.messages ?? []).filter(m => !m.bot_id && m.text && m.ts && Number(m.ts) < Number(before));
}

export type SlackFile = { name?: string; mimetype?: string; size?: number; url_private_download?: string; url_private?: string };

/** A file someone posted (needs files:read). Null if it can't be read. */
export async function download(file: SlackFile) {
  const url = file.url_private_download ?? file.url_private;
  if (!url || !config.slack.botToken || !url.startsWith("https://files.slack.com/")) return null;
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${config.slack.botToken}` }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("image/")) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}
