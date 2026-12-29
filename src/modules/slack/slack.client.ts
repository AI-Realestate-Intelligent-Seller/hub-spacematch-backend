// The Slack Web API calls the bot needs, with the current workspace's bot token (slack.team.ts).
import { logger } from "../../utils/logger.js";
import { allTeams, currentTeam, currentToken, viaKohda, withTeam } from "./slack.team.js";

type Json = Record<string, unknown>;
export type Block = Json;

export async function call<T extends Json>(method: string, body: Json, form = false): Promise<T & { ok: boolean; error?: string }> {
  const team = viaKohda(currentTeam());
  if (!team) return callWithToken<T>(await currentToken(), method, body, form);
  type Answer = T & { ok: boolean; error?: string };
  try {
    const { slackCall } = await import("../kohda-connect/kohda-connect.service.js");
    const data = (await slackCall(team, method, body, form)) as Answer;
    if (!data.ok) logger.warn("slack: API call failed", { method, team: currentTeam(), error: data.error });
    return data;
  } catch (e) {
    logger.warn("slack: Kohda couldn't make the call", { method, error: String(e).slice(0, 200) });
    return { ok: false, error: "unreachable" } as Answer;
  }
}

export async function callWithToken<T extends Json>(token: string | null, method: string, body: Json, form = false): Promise<T & { ok: boolean; error?: string }> {
  if (!token) return { ok: false, error: "not_configured" } as T & { ok: boolean; error?: string };
  try {
    const res = await fetch(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json; charset=utf-8",
      },
      body: form ? new URLSearchParams(body as Record<string, string>) : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))) as T & { ok: boolean; error?: string };
    if (!data.ok) logger.warn("slack: API call failed", { method, team: currentTeam(), error: data.error });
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

/** Replaces a message; false if Slack refused (e.g. invalid_blocks). */
export async function update(channel: string, ts: string, text: string, blocks?: Block[]): Promise<boolean> {
  return (await call("chat.update", { channel, ts, text, blocks: blocks ?? [] })).ok;
}

/** An emoji reaction on a message (needs reactions:write). Quietly does nothing without it. */
export async function react(channel: string, ts: string, name: string, remove = false) {
  await call(remove ? "reactions.remove" : "reactions.add", { channel, timestamp: ts, name });
}

/** Puts a file in a thread (needs files:write): get an upload URL, send the bytes, then share it in the thread. */
export async function uploadToThread(channel: string, threadTs: string, file: { name: string; bytes: Buffer; title?: string }): Promise<boolean> {
  const slot = await call<{ upload_url?: string; file_id?: string }>("files.getUploadURLExternal", { filename: file.name, length: String(file.bytes.length) }, true);
  if (!slot.ok || !slot.upload_url || !slot.file_id) return false;
  try {
    const res = await fetch(slot.upload_url, { method: "POST", body: new Uint8Array(file.bytes), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return false;
  } catch (e) {
    logger.warn("slack: file upload failed", { error: String(e).slice(0, 200) });
    return false;
  }
  const done = await call("files.completeUploadExternal", { files: [{ id: slot.file_id, title: file.title ?? file.name }], channel_id: channel, thread_ts: threadTs });
  return done.ok;
}

/** The connected workspace (in allTeams' order: Kohda's bot first) with an active Slack user for this
 *  email, and that user. A workspace that can't look people up (missing scope, revoked token) is passed over. */
export async function workspaceOf(email: string): Promise<{ team: string | null; user: string } | null> {
  const here = currentTeam();
  for (const team of here ? [here] : await allTeams()) {
    const who = await withTeam(team, () =>
      call<{ user?: { id?: string; deleted?: boolean; is_bot?: boolean } }>("users.lookupByEmail", { email }, true));
    if (who.ok && who.user?.id && !who.user.deleted && !who.user.is_bot) return { team, user: who.user.id };
  }
  return null;
}

/** A direct message from the bot to the Slack user with this email, in the first workspace that has them
 *  (needs users:read.email, im:write, chat:write). `reason` is Slack's error (users_not_found, …). */
export async function dmByEmail(email: string, text: string, blocks?: Block[]): Promise<{ ok: true } | { ok: false; reason: string }> {
  const found = await workspaceOf(email);
  if (!found) return { ok: false, reason: "users_not_found" };
  return withTeam(found.team, async () => {
    const im = await call<{ channel?: { id?: string } }>("conversations.open", { users: found.user });
    if (!im.ok || !im.channel?.id) return { ok: false as const, reason: im.error ?? "no_channel" };
    const sent = await call("chat.postMessage", { channel: im.channel.id, text, unfurl_links: false, unfurl_media: false, ...(blocks ? { blocks } : {}) });
    return sent.ok ? { ok: true as const } : { ok: false as const, reason: sent.error ?? "post_failed" };
  });
}

const botUsers = new Map<string, Promise<string | null>>();
/** The bot's own user id in the current workspace (to recognise mentions of it). */
export function botUserId() {
  const key = currentTeam() ?? "";
  let found = botUsers.get(key);
  if (!found) {
    found = call<{ user_id?: string }>("auth.test", {}).then(r => r.user_id ?? null);
    botUsers.set(key, found);
  }
  return found.then(id => {
    if (!id) botUsers.delete(key); // try again next time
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
  if (!url?.startsWith("https://files.slack.com/")) return null;
  const team = viaKohda(currentTeam());
  try {
    if (team) return await (await import("../kohda-connect/kohda-connect.service.js")).slackFile(team, url);
    const token = await currentToken();
    if (!token) return null;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("image/")) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}
