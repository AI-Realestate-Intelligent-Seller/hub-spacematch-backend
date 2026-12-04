// Import the B-Roll Library MP4s into storage (reels/broll/<cid>.mp4) and make a poster for each
// (reels/broll/posters/<cid>.jpg). Dry run by default; add --apply to upload.
//
//   npx tsx src/cli/import-broll.ts --drive [folderId] [--apply] [--force]
//       Reads the team Drive folder "SpaceMatch B-Roll Library (Team)" and its subfolders. Needs
//       REEL_DRIVE_SERVICE_ACCOUNT / REEL_DRIVE_PRIVATE_KEY, with the folder shared to that service account.
//   CONVEX_AUTH_TOKEN=<jwt> npx tsx src/cli/import-broll.ts --convex [--apply] [--force]
//       Copies the clips out of the old Hub's Convex storage (broll:list, the same call the live /broll page makes).
//       The token is a signed-in Hub user's Convex JWT (live Hub → DevTools → Local Storage → __convexAuthJWT_…);
//       it lasts about an hour. CONVEX_URL defaults to the production deployment. Every MP4 is also kept in
//       backend/broll-media/ (gitignored), so a re-run or a later local import doesn't download again.
//   npx tsx src/cli/import-broll.ts <media-directory> [--apply] [--force]
//       Reads MP4s from a local folder (e.g. the Drive folder downloaded as a zip and unpacked).
//
// Clips already in storage at the same size are skipped unless --force.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { objectSize, putObject } from "../integrations/storage/storage.client.js";
import { BROLL, type BrollClip } from "../modules/reel-studio/broll.catalog.js";
import { BROLL_DRIVE_FOLDER, brollKey, brollPosterKey } from "../modules/reel-studio/broll.service.js";
import { serviceAccountToken } from "../modules/reel-studio/reel-drive.js";

const run = promisify(execFile);
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const force = args.includes("--force");
const rest = args.filter(a => a !== "--apply" && a !== "--force");
const fromDrive = rest[0] === "--drive";
const fromConvex = rest[0] === "--convex";
const source = fromDrive ? rest[1] ?? BROLL_DRIVE_FOLDER : fromConvex ? "convex" : rest[0];
if (!source || rest.length > 2 || (!fromDrive && rest.length > 1)) {
  throw new Error("Usage: npx tsx src/cli/import-broll.ts (--convex | --drive [folderId] | <media-directory>) [--apply] [--force]");
}
const MAX_BYTES = 48 * 1024 * 1024; // Supabase free plan: 50 MB per object.

type Found = { name: string; size: number; read: () => Promise<Buffer> };

async function driveFiles(root: string): Promise<Found[]> {
  const token = await serviceAccountToken();
  const get = async (path: string, params: Record<string, string>) => {
    const r = await fetch(`https://www.googleapis.com/drive/v3/${path}?${new URLSearchParams({ supportsAllDrives: "true", ...params })}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(300_000),
    });
    if (!r.ok) throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r;
  };
  const out: Found[] = [];
  const queue = [root];
  const file = z.object({ id: z.string(), name: z.string(), mimeType: z.string(), size: z.coerce.number().optional() });
  while (queue.length) {
    const folder = queue.shift()!;
    let pageToken: string | undefined;
    do {
      const r = await get("files", {
        q: `'${folder}' in parents and trashed = false`, fields: "nextPageToken,files(id,name,mimeType,size)",
        includeItemsFromAllDrives: "true", pageSize: "1000", ...(pageToken ? { pageToken } : {}),
      });
      const page = z.object({ nextPageToken: z.string().optional(), files: z.array(file) }).parse(await r.json());
      for (const f of page.files) {
        if (f.mimeType === "application/vnd.google-apps.folder") queue.push(f.id);
        else if (f.name.toLowerCase().endsWith(".mp4")) {
          out.push({ name: f.name, size: f.size ?? 0, read: async () => Buffer.from(await (await get(`files/${encodeURIComponent(f.id)}`, { alt: "media" })).arrayBuffer()) });
        }
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
  }
  return out;
}

const CACHE = fileURLToPath(new URL("../../broll-media/", import.meta.url));

async function convexFiles(): Promise<Found[]> {
  const url = (process.env.CONVEX_URL || "https://astute-greyhound-719.convex.cloud").replace(/\/$/, "");
  const token = process.env.CONVEX_AUTH_TOKEN?.trim();
  if (!token) throw new Error("Set CONVEX_AUTH_TOKEN to a signed-in Hub user's Convex JWT (see the top of this file).");
  const r = await fetch(`${url}/api/query`, {
    method: "POST", headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ path: "broll:list", args: {}, format: "json" }), signal: AbortSignal.timeout(30_000),
  });
  const body = z.object({ status: z.string(), value: z.unknown().optional(), errorMessage: z.string().optional() }).parse(await r.json());
  if (body.status !== "success") throw new Error(`Convex broll:list failed: ${body.errorMessage ?? r.status} (is the token fresh?)`);
  const rows = z.array(z.object({ cid: z.string(), size: z.number(), url: z.string().nullable() })).parse(body.value);
  console.log(`Convex has ${rows.length} B-roll files.`);
  await mkdir(CACHE, { recursive: true });
  return rows.filter(row => row.url).map(row => ({
    name: `${row.cid}.mp4`, size: row.size,
    read: async () => {
      const path = join(CACHE, `${row.cid}.mp4`);
      const cached = await readFile(path).catch(() => null);
      if (cached?.length === row.size) return cached;
      const res = await fetch(row.url!, { signal: AbortSignal.timeout(300_000) });
      if (!res.ok) throw new Error(`Download ${row.cid} failed: ${res.status}`);
      const data = Buffer.from(await res.arrayBuffer());
      await writeFile(path, data);
      return data;
    },
  }));
}

async function localFiles(directory: string): Promise<Found[]> {
  const out: Found[] = [];
  for (const file of await readdir(directory, { recursive: true })) {
    if (!file.toLowerCase().endsWith(".mp4")) continue;
    const path = join(directory, file);
    const data = await readFile(path);
    out.push({ name: basename(file), size: data.length, read: async () => data });
  }
  return out;
}

async function poster(clip: BrollClip, video: Buffer, dir: string) {
  const src = join(dir, `${clip.cid}.mp4`);
  const jpg = join(dir, `${clip.cid}.jpg`);
  await writeFile(src, video);
  // 70% in: title cards and end cards have finished animating in by then.
  await run("ffmpeg", ["-nostdin", "-v", "error", "-y", "-ss", (clip.dur * 0.7).toFixed(2), "-i", src, "-frames:v", "1",
    "-vf", "scale=360:640:force_original_aspect_ratio=increase,crop=360:640", "-q:v", "4", jpg]);
  return readFile(jpg);
}

const found = fromConvex ? await convexFiles() : fromDrive ? await driveFiles(source) : await localFiles(source);
const byName = new Map<string, Found[]>();
for (const f of found) byName.set(f.name, [...(byName.get(f.name) ?? []), f]);
const work = await mkdtemp(join(tmpdir(), "broll-"));
let matched = 0;
let uploaded = 0;
let skipped = 0;
try {
  for (const clip of BROLL) {
    const candidates = [...(byName.get(`${clip.cid}.mp4`) ?? []), ...(byName.get(clip.file) ?? [])];
    // Drive copies of the same clip (e.g. in two subfolders) are fine when they are the same size.
    const sizes = new Set(candidates.map(c => c.size));
    if (!candidates.length || sizes.size > 1) {
      console.log(`${candidates.length ? "Ambiguous" : "Missing"}: ${clip.cid} (${clip.file})`);
      continue;
    }
    const f = candidates[0]!;
    if (f.size > MAX_BYTES) { console.log(`Too big for storage (${(f.size / 1e6).toFixed(0)} MB): ${clip.file}`); continue; }
    matched++;
    if (!apply) continue;
    const [have, havePoster] = await Promise.all([objectSize(brollKey(clip.cid)), objectSize(brollPosterKey(clip.cid))]);
    if (!force && have === f.size && havePoster) { skipped++; continue; }
    const data = await f.read();
    await putObject(brollKey(clip.cid), data, "video/mp4");
    await putObject(brollPosterKey(clip.cid), await poster(clip, data, work), "image/jpeg");
    uploaded++;
    console.log(`Uploaded ${clip.cid} (${(data.length / 1e6).toFixed(1)} MB)`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
console.log(apply
  ? `Uploaded ${uploaded}, already there ${skipped}, of ${matched} matched (catalog has ${BROLL.length}).`
  : `Matched ${matched} of ${BROLL.length} B-roll videos. Add --apply to upload.`);
if (!matched) process.exitCode = 1;
