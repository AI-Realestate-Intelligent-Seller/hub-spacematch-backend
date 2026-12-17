// Google sign-in (OAuth, offline access) and the few Drive v3 calls the Hub needs: folders, sharing, resumable
// uploads, listing videos, and copying a file from one account into another (streamed, no temp file).
// Scope is drive.file: the app only sees files and folders it created, or that the user picked in the Picker.
import { z } from "zod";
import { config } from "../../config/index.js";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
export const FOLDER_MIME = "application/vnd.google-apps.folder";

export class DriveError extends Error {
  readonly status: number;
  readonly reason?: string;
  constructor(message: string, status: number, reason?: string) {
    super(message);
    this.name = "DriveError";
    this.status = status;
    this.reason = reason;
  }
}

export const driveConfigured = () => !!(config.drive.clientId && config.drive.clientSecret && config.auth.secret);
export const redirectUri = () => `${config.appUrl}/api/v1/drive/callback`;

/** What a Google sign-in is for: Drive (default) or Calendar. Same OAuth client, its own scope and return address
 *  (each return address must be listed on the OAuth client in Google Cloud). */
export type GoogleGrant = { scope: string; redirect: string; missing: string };
const DRIVE_GRANT = (): GoogleGrant => ({ scope: DRIVE_SCOPE, redirect: redirectUri(), missing: "Drive access wasn't granted. Tick the Google Drive box on Google's screen." });

/** Google's consent page. access_type=offline + prompt=consent so Google returns a refresh token every time. */
export function authUrl(o: { state: string; codeChallenge: string; loginHint?: string; grant?: GoogleGrant }) {
  const grant = o.grant ?? DRIVE_GRANT();
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.search = new URLSearchParams({
    client_id: config.drive.clientId ?? "",
    redirect_uri: grant.redirect,
    response_type: "code",
    scope: `openid email ${grant.scope}`,
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "true",
    state: o.state,
    code_challenge: o.codeChallenge,
    code_challenge_method: "S256",
    ...(o.loginHint ? { login_hint: o.loginHint } : {}),
  }).toString();
  return u.toString();
}

/** Code → tokens + the Google account's email. */
export async function exchangeCode(code: string, verifier: string, grant: GoogleGrant = DRIVE_GRANT()) {
  const r = await fetch(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({ code, client_id: config.drive.clientId ?? "", client_secret: config.drive.clientSecret ?? "", code_verifier: verifier, grant_type: "authorization_code", redirect_uri: grant.redirect }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new DriveError("Google didn't accept the sign-in.", r.status);
  const t = z.object({ access_token: z.string(), refresh_token: z.string().optional(), scope: z.string().default(""), expires_in: z.number() }).parse(await r.json());
  if (!t.scope.split(" ").includes(grant.scope)) throw new DriveError(grant.missing, 403, "scope");
  if (!t.refresh_token) throw new DriveError("Google didn't return a long-term token. Try connecting again.", 400, "no_refresh");
  const p = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(10_000) });
  if (!p.ok) throw new DriveError("Couldn't read the Google account.", p.status);
  const { email } = z.object({ email: z.string().email() }).parse(await p.json());
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresIn: t.expires_in, email: email.toLowerCase(), scope: t.scope };
}

const tokenCache = new Map<string, { token: string; expires: number }>();
/** A fresh access token from a stored refresh token (cached until a minute before it expires). */
export async function accessToken(refreshToken: string): Promise<string> {
  const hit = tokenCache.get(refreshToken);
  if (hit && hit.expires > Date.now()) return hit.token;
  const r = await fetch(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({ client_id: config.drive.clientId ?? "", client_secret: config.drive.clientSecret ?? "", refresh_token: refreshToken, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    throw new DriveError(j.error === "invalid_grant" ? "The Google connection expired or was removed. Connect Google Drive again." : "Couldn't reach Google.", r.status, j.error);
  }
  const t = z.object({ access_token: z.string(), expires_in: z.number() }).parse(await r.json());
  tokenCache.set(refreshToken, { token: t.access_token, expires: Date.now() + (t.expires_in - 60) * 1000 });
  return t.access_token;
}

export async function revoke(refreshToken: string) {
  tokenCache.delete(refreshToken);
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, { method: "POST", signal: AbortSignal.timeout(8000) }).catch(() => null);
}

async function call<T>(token: string, path: string, init: RequestInit & { query?: Record<string, string> } = {}): Promise<T> {
  const { query, ...rest } = init;
  const url = `${path.startsWith("http") ? path : `${API}/${path}`}${query ? `?${new URLSearchParams(query)}` : ""}`;
  const r = await fetch(url, { ...rest, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(rest.headers ?? {}) }, signal: rest.signal ?? AbortSignal.timeout(20_000) });
  if (!r.ok) throw await driveError(r);
  return (r.status === 204 ? undefined : await r.json()) as T;
}

async function driveError(r: Response) {
  const j = (await r.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
  const reason = j.error?.errors?.[0]?.reason;
  const msg =
    reason === "storageQuotaExceeded"
      ? "The SpaceMatch Google Drive is full. Ask the office to free up space or upgrade storage."
      : r.status === 404
        ? "That Drive file or folder can't be found (or the Hub can't see it)."
        : (j.error?.message ?? `Google Drive error ${r.status}`);
  return new DriveError(msg, r.status, reason);
}

export type DriveFile = { id: string; name: string; mimeType: string; size?: number; createdTime?: string; webViewLink?: string; thumbnailLink?: string; trashed?: boolean; parents?: string[] };
const FILE_FIELDS = "id,name,mimeType,size,createdTime,webViewLink,thumbnailLink,trashed,parents";

export async function getFile(token: string, id: string): Promise<DriveFile> {
  return call<DriveFile>(token, `files/${encodeURIComponent(id)}`, { query: { fields: FILE_FIELDS, supportsAllDrives: "true" } });
}

export async function createFolder(token: string, name: string, parent?: string): Promise<DriveFile> {
  return call<DriveFile>(token, "files", { method: "POST", query: { fields: FILE_FIELDS }, body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}) }) });
}

/** Moves a file or folder into `to` (out of all its current parents). Its contents and links stay the same. */
export async function moveTo(token: string, id: string, to: string, from: string[]): Promise<DriveFile> {
  return call<DriveFile>(token, `files/${encodeURIComponent(id)}`, {
    method: "PATCH",
    query: { addParents: to, removeParents: from.join(","), fields: FILE_FIELDS, supportsAllDrives: "true" },
    body: "{}",
  });
}

/** Gives `email` access to a file or folder. Google Workspace/Gmail accounts aren't emailed; others get an invite. */
export async function share(token: string, fileId: string, email: string, role: "reader" | "writer") {
  const body = JSON.stringify({ type: "user", role, emailAddress: email });
  try {
    await call(token, `files/${encodeURIComponent(fileId)}/permissions`, { method: "POST", query: { sendNotificationEmail: "false", supportsAllDrives: "true" }, body });
  } catch (e) {
    // Non-Google addresses can only be shared with an invitation email.
    if (e instanceof DriveError && e.status === 400) await call(token, `files/${encodeURIComponent(fileId)}/permissions`, { method: "POST", query: { sendNotificationEmail: "true", supportsAllDrives: "true" }, body });
    else throw e;
  }
}

/** Videos directly inside a folder, newest first. */
export async function listVideos(token: string, folderId: string): Promise<DriveFile[]> {
  const q = [`'${folderId.replace(/'/g, "")}' in parents`, "trashed = false", "mimeType contains 'video/'"].join(" and ");
  const r = await call<{ files: DriveFile[] }>(token, "files", {
    query: { q, fields: `files(${FILE_FIELDS})`, orderBy: "createdTime desc", pageSize: "200", supportsAllDrives: "true", includeItemsFromAllDrives: "true" },
  });
  return r.files.map(f => ({ ...f, size: f.size === undefined ? undefined : Number(f.size) }));
}

/**
 * Starts a resumable upload into `folderId` and returns the session URL. The browser then sends the file straight
 * to Google (big phone videos never pass through our servers). `origin` lets Google answer the browser's CORS check.
 */
export async function startUpload(token: string, o: { folderId: string; name: string; mimeType: string; size: number; origin: string; description?: string }): Promise<string> {
  const r = await fetch(`${UPLOAD}?uploadType=resumable&supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": o.mimeType,
      "X-Upload-Content-Length": String(o.size),
      Origin: o.origin,
    },
    body: JSON.stringify({ name: o.name, parents: [o.folderId], mimeType: o.mimeType, ...(o.description ? { description: o.description } : {}) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw await driveError(r);
  const location = r.headers.get("location");
  if (!location) throw new DriveError("Google didn't start the upload.", 502);
  return location;
}

/** Sends a file's bytes to an upload session from startUpload, as one streamed request. */
export async function sendUpload(session: string, body: ReadableStream<Uint8Array>, size: number, mimeType: string, signal?: AbortSignal): Promise<DriveFile> {
  const up = await fetch(session, {
    method: "PUT",
    headers: { "Content-Length": String(size), "Content-Type": mimeType },
    body,
    // @ts-expect-error Node's fetch needs duplex for a streamed request body
    duplex: "half",
    signal,
  });
  if (!up.ok) throw await driveError(up);
  return (await up.json()) as DriveFile;
}

/** Google Docs, Sheets and Slides have no file to download: they're exported (as PDF, or CSV for a sheet). */
const EXPORTS: Record<string, { mimeType: string; ext: string }> = {
  "application/vnd.google-apps.document": { mimeType: "application/pdf", ext: "pdf" },
  "application/vnd.google-apps.presentation": { mimeType: "application/pdf", ext: "pdf" },
  "application/vnd.google-apps.drawing": { mimeType: "application/pdf", ext: "pdf" },
  "application/vnd.google-apps.spreadsheet": { mimeType: "text/csv", ext: "csv" },
};

/** One file's bytes as a stream, with the name and type to save it under. */
export async function download(token: string, fileId: string, signal?: AbortSignal): Promise<{ name: string; mimeType: string; body: ReadableStream<Uint8Array> }> {
  const meta = await getFile(token, fileId);
  if (meta.trashed) throw new DriveError(`“${meta.name}” is in the Google Drive trash.`, 400);
  const id = encodeURIComponent(fileId);
  const exported = EXPORTS[meta.mimeType];
  if (!exported && meta.mimeType.startsWith("application/vnd.google-apps.")) throw new DriveError(`“${meta.name}” is a Google ${meta.mimeType.split(".").pop()} and can't be brought in.`, 400);
  const url = exported
    ? `${API}/files/${id}/export?mimeType=${encodeURIComponent(exported.mimeType)}`
    : `${API}/files/${id}?alt=media&supportsAllDrives=true`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal });
  if (!r.ok || !r.body) throw await driveError(r);
  const name = exported && !meta.name.toLowerCase().endsWith(`.${exported.ext}`) ? `${meta.name}.${exported.ext}` : meta.name;
  return { name, mimeType: exported?.mimeType ?? (/^[\w.+-]+\/[\w.+-]+$/.test(meta.mimeType) ? meta.mimeType : "application/octet-stream"), body: r.body };
}

/** Copies a file the source account can read into the target account's folder, streaming bytes through. */
export async function copyAcross(sourceToken: string, fileId: string, targetToken: string, folderId: string, origin: string, signal?: AbortSignal): Promise<DriveFile> {
  const meta = await getFile(sourceToken, fileId);
  if (!meta.mimeType.startsWith("video/")) throw new DriveError("Only videos can be added.", 400);
  const size = Number(meta.size ?? 0);
  if (!size) throw new DriveError("That video is empty or still processing in Google Drive.", 400);
  const session = await startUpload(targetToken, { folderId, name: meta.name, mimeType: meta.mimeType, size, origin });
  const src = await fetch(`${API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${sourceToken}` }, signal });
  if (!src.ok || !src.body) throw await driveError(src);
  const up = await fetch(session, {
    method: "PUT",
    headers: { "Content-Length": String(size), "Content-Type": meta.mimeType },
    body: src.body,
    // @ts-expect-error Node's fetch needs duplex for a streamed request body
    duplex: "half",
    signal,
  });
  if (!up.ok) throw await driveError(up);
  return (await up.json()) as DriveFile;
}
