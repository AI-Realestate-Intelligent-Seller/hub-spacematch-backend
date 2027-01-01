// A coding task's preview, for anyone with its link: no sign-in, for an hour, and only to look at (as in standalone Kohda).
//
// The pages were drawn on the AI's machine (coding.preview-script.ts): their HTML, styles and pictures, without scripts,
// from the Hub running there on made-up data. They come from code nobody has approved, so they are never trusted: the
// website shows them in a frame where no script can run, and their files are served so a browser won't run them either.
//
//   POST /coding/tasks/:id/preview      (admins) → { url, expiresAt }
//   GET  /public/previews/:token        → { title, expiresAt, pages: [{ file, path, title }] }
//   GET  /public/previews/:token/:file  → one of its files
import { randomBytes } from "node:crypto";
import { and, eq, gt, lt, or } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { conflict, notFound } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { type CodingTask, codingPreviewFiles, codingPreviews, codingTasks } from "./coding.model.js";

const MINUTE = 60_000;
const LIVES_MS = 60 * MINUTE;
/** A link with less time left than this is replaced when someone asks for one. */
const FRESH_MS = 30 * MINUTE;
const KEEP_DAYS = 14;
const MAX_PAGES = 40;
const MAX_BYTES = 40_000_000;
const FILE_NAME = /^[0-9a-f]{16}\.[a-z0-9]{2,5}$/;
const FILE_TYPE = /^(text\/css|(image|font)\/[a-z0-9.+-]{2,40})$/;

const drawn = z.object({
  pages: z.array(z.object({ path: z.string(), title: z.string().nullish(), html: z.string().min(1) })).min(1),
  files: z.record(z.string(), z.object({ type: z.string(), data: z.string() })).default({}),
});
type File = { name: string; type: string; content: Buffer };

/** What submit.py handed over, with only what a preview is made of. Null when it can't be read. */
export function readDrawn(given: unknown): { pages: { path: string; title: string }[]; files: File[] } | null {
  const parsed = drawn.safeParse(given);
  if (!parsed.success) return null;
  let left = MAX_BYTES;
  const files: File[] = [];
  const add = (file: File) => {
    if (file.content.length > left) return false;
    left -= file.content.length;
    return files.push(file) > 0;
  };
  const pages: { path: string; title: string }[] = [];
  for (const p of parsed.data.pages.slice(0, MAX_PAGES)) {
    if (!add({ name: `page-${pages.length}.html`, type: "text/html", content: Buffer.from(p.html) })) break;
    pages.push({ path: p.path.slice(0, 300), title: (p.title ?? "").slice(0, 200) });
  }
  for (const [name, f] of Object.entries(parsed.data.files)) {
    if (FILE_NAME.test(name) && FILE_TYPE.test(f.type)) add({ name, type: f.type, content: Buffer.from(f.data, "base64") });
  }
  return pages.length ? { pages, files } : null;
}

const db = () => getOrm();

/** Approved, rejected or being changed: the preview and its link are gone. */
export const endPreview = (taskId: string) => db().delete(codingPreviews).where(eq(codingPreviews.taskId, taskId));

/** Saves the preview that came with the work, in place of an older one. Returns why there is none (null = there is one). */
export async function keepPreview(taskId: string, given: unknown): Promise<string | null> {
  await db().delete(codingPreviews).where(or(eq(codingPreviews.taskId, taskId), lt(codingPreviews.createdAt, new Date(Date.now() - KEEP_DAYS * 24 * 60 * MINUTE))));
  const why = z.object({ note: z.string().min(1) }).safeParse(given);
  if (why.success) return why.data.note.slice(0, 300);
  if (!given) return "The AI didn't make one.";
  const found = readDrawn(given);
  if (!found) return "It couldn't be read.";
  try {
    await db().transaction(async tx => {
      await tx.insert(codingPreviews).values({ taskId, pages: found.pages });
      for (const f of found.files) await tx.insert(codingPreviewFiles).values({ taskId, ...f });
    });
    return null;
  } catch (e) {
    // The work itself is fine: it's reviewed without a preview.
    logger.warn("coding desk: preview not saved", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    return "It couldn't be saved.";
  }
}

export async function previewPages(taskId: string): Promise<number> {
  const [row] = await db().select({ pages: codingPreviews.pages }).from(codingPreviews).where(eq(codingPreviews.taskId, taskId));
  return row?.pages.length ?? 0;
}

/** The preview's link: the same one while it has time left, else a new one. Null when the task has no preview now. */
export async function previewLinkOf(t: Pick<CodingTask, "id" | "status">): Promise<{ url: string; expiresAt: string } | null> {
  if (t.status !== "ready") return null;
  const [row] = await db().select({ token: codingPreviews.token, expiresAt: codingPreviews.expiresAt }).from(codingPreviews).where(eq(codingPreviews.taskId, t.id));
  if (!row) return null;
  let { token, expiresAt } = row;
  if (!token || !expiresAt || expiresAt.getTime() - Date.now() < FRESH_MS) {
    token = randomBytes(18).toString("base64url");
    expiresAt = new Date(Date.now() + LIVES_MS);
    await db().update(codingPreviews).set({ token, expiresAt }).where(eq(codingPreviews.taskId, t.id));
  }
  return { url: `${config.appUrl.replace(/\/$/, "")}/preview/${token}`, expiresAt: expiresAt.toISOString() };
}

export async function makePreviewLink(t: CodingTask) {
  const link = await previewLinkOf(t);
  if (!link) throw conflict("This task has no preview right now.");
  return link;
}

/** The preview behind a link that still works: the hour isn't over and the task still waits for a decision. */
async function live(token: string) {
  const [row] = await db().select({ taskId: codingPreviews.taskId, pages: codingPreviews.pages, expiresAt: codingPreviews.expiresAt, title: codingTasks.title })
    .from(codingPreviews).innerJoin(codingTasks, eq(codingTasks.id, codingPreviews.taskId))
    .where(and(eq(codingPreviews.token, token), gt(codingPreviews.expiresAt, new Date()), eq(codingTasks.status, "ready")));
  if (!row) throw notFound("This preview has ended. A link works for one hour, or until the work is approved. Open it again from the Coding desk or the chat.");
  return row;
}

const tokenOf = z.string().regex(/^[\w-]{20,40}$/);
export const publicPreviewRoutes = Router();
publicPreviewRoutes.use((_req, res, next) => {
  res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  next();
});
publicPreviewRoutes.get("/:token", async (req, res) => {
  const p = await live(tokenOf.parse(req.params.token));
  res.json({ title: p.title, expiresAt: p.expiresAt, pages: p.pages.map((page, i) => ({ file: `page-${i}.html`, ...page })) });
});
publicPreviewRoutes.get("/:token/:file", async (req, res) => {
  const { taskId } = await live(tokenOf.parse(req.params.token));
  const [file] = await db().select().from(codingPreviewFiles).where(and(eq(codingPreviewFiles.taskId, taskId), eq(codingPreviewFiles.name, z.string().max(60).parse(req.params.file))));
  if (!file) throw notFound("No such file.");
  res.set({
    "Content-Type": file.type === "text/html" ? "text/plain; charset=utf-8" : file.type,
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    // The page that shows them has no address of its own; whoever has the link may read them anyway.
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  res.removeHeader("Access-Control-Allow-Credentials");
  res.send(file.content);
});
