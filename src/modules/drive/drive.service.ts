// Agent Videos on Google Drive (Michael's personal Drive):
//   SpaceMatch Drive (owner, connected once by an admin) › "Agent Videos" › <Agent Name>
//   (agents linked to a broker: "Agent Videos" › <Broker Name> › <Agent Name>; see drive.folders.ts)
// The Hub creates the folders with the owner's connection and shares each agent's folder with that agent (editor),
// so they can also open it in Drive. Agents upload in the Hub (straight from the browser to Google), or connect
// their own Google Drive (optional) and pick videos there; the worker copies those in. Reel Studio reads the
// folders (reel-drive.ts). The read-only service account, when set up, is given access to "Agent Videos" so it
// also sees files agents add in Drive by hand.
import { config } from "../../config/index.js";
import * as google from "../../integrations/google/drive.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, HttpError, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { open, seal } from "../../utils/secret-box.js";
import { wakeWorker } from "../cma-builder/worker-wake.js";
import { chatUpload, uploadStream } from "../assistant/assistant.uploads.js";
import { enqueue } from "../jobs/job.service.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { findActiveUserByEmail } from "../users/user.service.js";
import type { UserRow } from "../users/user.model.js";
import { folderAccess, underBroker } from "./drive.folders.js";
import * as users from "../users/user.repository.js";
import * as repo from "./drive.repository.js";
import type { DriveConnection } from "./drive.model.js";
import { can } from "../../shared/permissions.js";

export const JOB_IMPORT = "drive.import";
export const JOB_FROM_CHAT = "drive.from-chat";
const PURPOSE = "drive-refresh-token";
const ROOT_KEY = "drive.root";
const MAX_UPLOAD = 10 * 1024 ** 3; // 10 GB per video
type Root = { folderId: string; name: string; ownerEmail: string; sharedWithServiceAccount?: string };

const isAdmin = (u: AuthUser) => u.role === "admin";
const isStaff = (u: AuthUser) => can(u, "agents.act_for");
const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;

function needConfigured() {
  if (!google.driveConfigured()) throw serviceUnavailable("Google Drive isn't set up yet (Google sign-in settings).");
}

// ---------- Tokens ----------

/** Access token for the SpaceMatch Drive (owner) connection, or an error saying it isn't connected. */
/** A token from a saved connection. When Google no longer accepts it (revoked, the app's access removed, a 7-day
 * token of an app still in "Testing"), the dead connection is dropped so Settings shows Connect again, and the
 * person gets a clear "connect again" message instead of a server error. */
async function tokenOf(c: DriveConnection, gone: string): Promise<string> {
  try {
    return await google.accessToken(open(c.refreshToken, PURPOSE));
  } catch (e) {
    if (e instanceof google.DriveError && e.reason === "invalid_grant") {
      logger.warn("drive: saved Google sign-in no longer works; removed", { kind: c.kind, user: c.userEmail });
      await repo.remove(c.id).catch(() => undefined);
      throw new HttpError(409, "drive_reconnect", gone);
    }
    if (e instanceof google.DriveError) throw new HttpError(502, "drive_unavailable", e.message);
    throw e;
  }
}

export async function ownerAccessToken(): Promise<string> {
  const c = await repo.findOwner();
  if (!c) throw serviceUnavailable("The SpaceMatch Google Drive isn't connected yet. An admin connects it in Settings.");
  return tokenOf(c, "The SpaceMatch Google Drive connection expired or was removed. An admin connects it again in Settings › Google Drive.");
}

async function agentAccessToken(email: string): Promise<string | null> {
  const c = await repo.findAgent(email);
  return c ? tokenOf(c, "Your Google Drive connection expired or was removed. Connect Google Drive again in Settings.") : null;
}

/** Token that can see every clip in an agent's folder: the service account if set up, else the owner. */
async function readToken(): Promise<string> {
  const { serviceAccountConfigured, serviceAccountToken } = await import("../reel-studio/reel-drive.js");
  return serviceAccountConfigured() ? serviceAccountToken() : ownerAccessToken();
}

// ---------- Folders ----------

/** "Agent Videos" in the owner's Drive (created the first time; recreated if it was deleted). */
export async function ensureRoot(): Promise<Root> {
  const token = await ownerAccessToken();
  const owner = (await repo.findOwner())!;
  let root = await getSetting<Root | null>(ROOT_KEY, null);
  if (root && root.ownerEmail === owner.googleEmail) {
    const f = await google.getFile(token, root.folderId).catch(() => null);
    if (!f || f.trashed) root = null;
  } else root = null;
  if (!root) {
    const f = await google.createFolder(token, config.drive.rootFolderName);
    root = { folderId: f.id, name: f.name, ownerEmail: owner.googleEmail };
    logger.info("drive: created root folder", { folderId: f.id });
  }
  // The read-only service account (Reel Studio) can then see every agent's clips, even ones added in Drive directly.
  const sa = config.reelStudio.driveAccount;
  if (sa && root.sharedWithServiceAccount !== sa) {
    await google.share(token, root.folderId, sa, "reader").catch(e => logger.warn("drive: couldn't share root with service account", { error: String(e) }));
    root = { ...root, sharedWithServiceAccount: sa };
  }
  await setSetting(ROOT_KEY, root, owner.userEmail);
  return root;
}

/** The person's own folder (layout in drive.folders.ts): created and shared with them the first time, and moved
 *  (videos and links kept) when they join or leave a broker. */
export async function ensureAgentFolder(email: string): Promise<{ id: string; url: string }> {
  const user = await users.findUserByEmail(email);
  if (!user || user.status !== "active") throw badRequest("That agent isn't in the Hub.");
  const token = await ownerAccessToken();
  const root = await ensureRoot();
  const broker = user.brokerId ? await users.findUserById(user.brokerId) : null;
  const parent = broker && underBroker(user, broker) ? (await personFolder(token, root, broker, root.folderId)).id : root.folderId;
  return personFolder(token, root, user, parent);
}

/** `person`'s folder directly inside `parent`: reuses theirs (moving it if it sits elsewhere in Agent Videos) or makes one. */
async function personFolder(token: string, root: Root, person: UserRow, parent: string): Promise<{ id: string; url: string }> {
  const f = person.driveFolderId ? await google.getFile(token, person.driveFolderId).catch(() => null) : null;
  if (f && !f.trashed && f.parents?.includes(parent)) return { id: f.id, url: folderUrl(f.id) };
  if (f && !f.trashed && f.parents?.length && (await insideAgentVideos(token, root, f.parents))) {
    await google.moveTo(token, f.id, parent, f.parents);
    logger.info("drive: moved folder", { email: person.email, folderId: f.id, parent });
    return { id: f.id, url: folderUrl(f.id) };
  }
  const made = await google.createFolder(token, person.name || person.email, parent);
  await users.updateUser(person.id, { driveFolderId: made.id });
  // Agents edit their own folder: open it in Drive and add videos there too (Michael's choice, 2026-12-01).
  // Brokers get view access; it carries down to their agents' folders inside.
  const access = folderAccess(person);
  for (const to of new Set([person.email.toLowerCase(), (await repo.findAgent(person.email))?.googleEmail].filter((x): x is string => !!x))) {
    await google.share(token, made.id, to, access).catch(e => logger.warn("drive: couldn't share folder", { to, error: String(e) }));
  }
  logger.info("drive: created folder", { email: person.email, folderId: made.id, parent });
  return { id: made.id, url: folderUrl(made.id) };
}

/** Is a folder with these parents the Hub's (in Agent Videos, or in a broker's folder there)? Old folders from
 *  elsewhere are left alone and a new one is made. */
async function insideAgentVideos(token: string, root: Root, parents: string[]): Promise<boolean> {
  if (parents.includes(root.folderId)) return true;
  for (const id of parents) {
    const p = await google.getFile(token, id).catch(() => null);
    if (p && !p.trashed && p.parents?.includes(root.folderId)) return true;
  }
  return false;
}

/** Staff may act for an agent; everyone else for themselves. */
async function subject(actor: AuthUser, as?: string) {
  if (!as || !isStaff(actor) || as.toLowerCase() === actor.email.toLowerCase()) return actor.email.toLowerCase();
  const u = await findActiveUserByEmail(as.toLowerCase());
  if (!u) throw badRequest("That agent isn't in the Hub.");
  return u.email.toLowerCase();
}

// ---------- What the pages read ----------

/** Profile connection status for the signed-in user's Google account. */
export async function personalStatus(actor: AuthUser) {
  const mine = await repo.findAgent(actor.email);
  return { configured: google.driveConfigured(), connected: !!mine, googleEmail: mine?.googleEmail ?? null };
}

/** GET /drive/status */
export async function status(actor: AuthUser, as?: string) {
  const email = await subject(actor, as);
  const [owner, mine, row] = await Promise.all([repo.findOwner(), repo.findAgent(email), users.findUserByEmail(email)]);
  const root = owner ? await getSetting<Root | null>(ROOT_KEY, null) : null;
  return {
    configured: google.driveConfigured(),
    canManage: isAdmin(actor),
    owner: owner ? { connected: true, ...(isStaff(actor) ? { googleEmail: owner.googleEmail } : {}), rootFolderUrl: root ? folderUrl(root.folderId) : null } : { connected: false },
    me: { connected: !!mine, googleEmail: mine?.googleEmail ?? null, folderUrl: row?.driveFolderId ? folderUrl(row.driveFolderId) : null },
    picker: { enabled: !!(config.drive.pickerApiKey && config.drive.pickerAppId) },
    serviceAccount: !!config.reelStudio.driveAccount,
  };
}

/** GET /drive/videos: the clips in the agent's folder. */
export async function videos(actor: AuthUser, as?: string) {
  needConfigured();
  const email = await subject(actor, as);
  const folder = await ensureAgentFolder(email);
  const files = await google.listVideos(await readToken(), folder.id);
  return { folderUrl: folder.url, files: files.map(f => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: f.size ?? null, createdAt: f.createdTime ?? null, webViewLink: f.webViewLink ?? null, thumbnailLink: f.thumbnailLink ?? null })) };
}

/** POST /drive/upload: a resumable upload session into the agent's folder (the browser sends the file to Google). */
export async function uploadSession(actor: AuthUser, input: { name: string; size: number; mimeType: string; note?: string; as?: string }) {
  needConfigured();
  if (!input.mimeType.startsWith("video/")) throw badRequest("Only videos can be uploaded here.");
  if (input.size <= 0 || input.size > MAX_UPLOAD) throw badRequest("Videos can be up to 10 GB.");
  const email = await subject(actor, input.as);
  const folder = await ensureAgentFolder(email);
  const uploadUrl = await google.startUpload(await ownerAccessToken(), {
    folderId: folder.id,
    name: input.name.replace(/[\\/]/g, "-").slice(0, 200),
    mimeType: input.mimeType,
    size: input.size,
    origin: config.appUrl,
    description: input.note ? input.note.slice(0, 500) : undefined,
  });
  return { uploadUrl, folderUrl: folder.url };
}

/** GET /drive/picker: what the browser needs to open Google's file picker on the agent's own Drive. */
export async function pickerConfig(actor: AuthUser) {
  needConfigured();
  if (!config.drive.pickerApiKey || !config.drive.pickerAppId) throw serviceUnavailable("The Google Drive picker isn't set up yet (Picker API key).");
  const token = await agentAccessToken(actor.email);
  if (!token) throw badRequest("Connect your Google Drive first.");
  return { accessToken: token, apiKey: config.drive.pickerApiKey, appId: config.drive.pickerAppId, clientId: config.drive.clientId };
}

/** POST /drive/import { fileIds }: copy videos the agent picked in their own Drive into their folder (worker). */
export async function importPicked(actor: AuthUser, fileIds: string[]) {
  needConfigured();
  if (!(await repo.findAgent(actor.email))) throw badRequest("Connect your Google Drive first.");
  await ensureAgentFolder(actor.email);
  for (const fileId of fileIds) await enqueue(JOB_IMPORT, { email: actor.email.toLowerCase(), fileId });
  await wakeWorker("drive import");
  return { queued: fileIds.length };
}

/**
 * POST /drive/from-upload { upload, note?, as? }: a video attached in the Kohda chat goes into the agent's folder
 * (My videos). The worker streams it from storage to Drive (it can be gigabytes).
 */
export async function importFromChat(actor: AuthUser, input: { upload: string; note?: string; as?: string }) {
  needConfigured();
  const up = await chatUpload(actor, input.upload);
  if (!up.mimeType.startsWith("video/")) throw badRequest("Only videos can be added to My videos.");
  if (up.size > MAX_UPLOAD) throw badRequest("Videos can be up to 10 GB.");
  const email = await subject(actor, input.as);
  await ensureAgentFolder(email);
  await enqueue(JOB_FROM_CHAT, { email, uploaderId: actor.id, upload: input.upload, note: input.note ?? "" });
  await wakeWorker("drive from chat");
  return { queued: 1, name: up.name };
}

/** Job "drive.from-chat" (worker). */
export async function runFromChat(p: { email: string; uploaderId: string; upload: string; note?: string }) {
  const up = await chatUpload({ id: p.uploaderId }, p.upload);
  const folder = await ensureAgentFolder(p.email);
  const signal = AbortSignal.timeout(14 * 60_000);
  const session = await google.startUpload(await ownerAccessToken(), {
    folderId: folder.id, name: up.name.replace(/[\\/]/g, "-").slice(0, 200), mimeType: up.mimeType, size: up.size, origin: config.appUrl,
    description: p.note ? p.note.slice(0, 500) : undefined,
  });
  const f = await google.sendUpload(session, uploadStream(up, signal), up.size, up.mimeType, signal);
  logger.info("drive: added video from chat", { email: p.email, newId: f.id, name: f.name });
}

/** Files picked from the person's own Google Drive in the Kohda chat: copied into chat storage, one after another,
 * and returned as attachments (the same as files picked with the paperclip). Up to 1 GB each, so it fits one request. */
export async function filesToChat(actor: AuthUser, fileIds: string[]) {
  needConfigured();
  const token = await agentAccessToken(actor.email);
  if (!token) throw badRequest("Connect your Google Drive first.");
  const { saveUpload } = await import("../assistant/assistant.uploads.js");
  const signal = AbortSignal.timeout(270_000);
  const out = [];
  for (const fileId of fileIds) {
    const file = await google.download(token, fileId, signal);
    out.push(await saveUpload(actor, file, file.body, 1024 ** 3));
  }
  return out;
}

/** Job "drive.import" (worker): stream one picked video from the agent's Drive into their folder. */
export async function runImport(email: string, fileId: string) {
  const source = await agentAccessToken(email);
  if (!source) return; // disconnected meanwhile
  const folder = await ensureAgentFolder(email);
  const f = await google.copyAcross(source, fileId, await ownerAccessToken(), folder.id, config.appUrl, AbortSignal.timeout(14 * 60_000));
  logger.info("drive: imported video", { email, fileId, newId: f.id, name: f.name });
}

// ---------- Connect / disconnect ----------

/** After Google's consent screen: save the connection; set up folders. */
export async function saveConnection(actor: AuthUser, kind: "owner" | "agent", code: string, verifier: string) {
  if (kind === "owner" && !isAdmin(actor)) throw forbidden("Only an admin can connect the SpaceMatch Drive.");
  const t = await google.exchangeCode(code, verifier);
  const old = kind === "owner" ? await repo.findOwner() : await repo.findAgent(actor.email);
  await repo.upsert({ kind, userEmail: kind === "owner" ? "owner" : actor.email.toLowerCase(), googleEmail: t.email, refreshToken: seal(t.refreshToken, PURPOSE), scope: t.scope });
  // Google can revoke the entire grant when a token is revoked. Keep the current grant when
  // reconnecting the same account, and keep other Hub connections to that account usable.
  if (old && old.googleEmail !== t.email && await repo.countGoogleConnections(old.googleEmail) === 0) {
    await google.revoke(open(old.refreshToken, PURPOSE)).catch(() => null);
  }
  if (kind === "owner") await ensureRoot();
  else await agentFolderOnConnect(actor.email, t.email);
  return t.email;
}

/** An agent connected their Google account: make sure their Agent Videos folder exists and that the
 *  connected Google account can edit it. Never fails the connection (the SpaceMatch Drive may not be
 *  connected yet; staff can retry from Team roster). */
async function agentFolderOnConnect(hubEmail: string, googleEmail: string) {
  try {
    const f = await ensureAgentFolder(hubEmail);
    if (googleEmail.toLowerCase() !== hubEmail.toLowerCase()) {
      await google.share(await ownerAccessToken(), f.id, googleEmail, "writer").catch(e => logger.warn("drive: couldn't share agent folder", { error: String(e) }));
    }
  } catch (e) {
    logger.warn("drive: no agent folder on connect", { error: String(e) });
  }
}

/** POST /drive/disconnect { kind } */
export async function disconnect(actor: AuthUser, kind: "owner" | "agent") {
  if (kind === "owner" && !isAdmin(actor)) throw forbidden("Only an admin can disconnect the SpaceMatch Drive.");
  const c = kind === "owner" ? await repo.findOwner() : await repo.findAgent(actor.email);
  if (!c) return { ok: true };
  await repo.remove(c.id);
  if (await repo.countGoogleConnections(c.googleEmail) === 0) {
    await google.revoke(open(c.refreshToken, PURPOSE)).catch(() => null);
  }
  return { ok: true };
}
