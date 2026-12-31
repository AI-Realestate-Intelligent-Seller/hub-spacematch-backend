// /api/v1/assistant (signed in): the Hub assistant. With KOHDA_URL + KOHDA_SERVICE_KEY set, chats run in Kohda
// (kohda/, FastAPI + LangGraph) and these routes pass them through (kohda.client.ts); otherwise Jarvis runs here.
// The mic and read-aloud (listen/speak) always run here. ask and confirm stream with Accept: text/event-stream
// (events text, steps, then done with the thread).
//   GET    /assistant/status          → { enabled, name, dailyLimit, usedToday }
//   GET    /assistant/theme           → the chat panel's colors (Kohda's THEME.md) or null
//   GET    /assistant/threads         → [{ id, title, updatedAt }]   (this person's last 30 chats)
//   GET    /assistant/threads/:id     → { id, title, messages }
//   POST   /assistant/ask { threadId?, text } → { id, title, messages, pending }   (answer included)
//   POST   /assistant/threads/:id/confirm  → runs the actions waiting for Confirm, then the answer
//   POST   /assistant/threads/:id/cancel   → nothing runs
//   GET    /assistant/admin/actions   (admins) every action Jarvis proposed and what happened
//   GET    /assistant/admin/usage?days=30   (admins) questions, tokens and estimated cost per person
//   GET    /assistant/admin/settings   (admins, Kohda only) limits per person and web search
//   PUT    /assistant/admin/settings   the whole set (settingsBody); applies from the next question
//   GET    /assistant/admin/voice      (admins) the Hub's read-aloud voice (Admin panel › Settings)
//   POST   /assistant/admin/voice { assetId, name, consent }  → starts making it from an uploaded recording
//   DELETE /assistant/admin/voice      read aloud goes back to the default voice
//   DELETE /assistant/threads/:id
//   POST   /assistant/listen { language? } → { url }   (single-use ElevenLabs live-transcription socket for the mic, in one of
//                                                     their preferred languages: the one asked for if it's theirs, else the main one)
//   POST   /assistant/speak { text }  → audio/mpeg (an answer read aloud)
//   GET    /assistant/uploads/:id/content  → an image the person attached or Kohda made (theirs only), for the chat and Kohda
//   GET    /assistant/uploads/:id/file     → a document the person attached (PDF, Word, Excel, CSV, text; theirs only), for Kohda to read
//   POST   /assistant/images { prompt, upload?, name? } → a new upload: the attached image edited, or a new image (Gemini)
//   POST   /assistant/audio { mode: speak|sing, text, style?, seconds?, name? } → a new upload: an MP3 (ElevenLabs; assistant.audio.ts)
//   POST   /assistant/files { name, mimeType, data (base64) } → a new upload: a file Kohda's sandbox made (Kohda's own call)
//   GET    /assistant/uploads/:id/download → any upload of theirs as a download (the chat's player and Download link)
//   GET    /assistant/memories · PATCH/DELETE /assistant/memories/:id · DELETE /assistant/memories   the person's own notes (Kohda RAG memory)
//   POST   /assistant/feedback { threadId, messageId?, rating: 1 | -1, comment? }
//   *      /assistant/admin/rag/…     (admins) the Knowledge page: status, sources + sync, documents (list, upload, remove)
import type { Request } from "express";
import { Router } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import type { Caller } from "./assistant.tools.js";
import * as service from "./assistant.service.js";
import * as voice from "./assistant.voice.js";
import { kohda, kohdaAnswer, kohdaEnabled } from "./kohda.client.js";
import * as uploads from "./assistant.uploads.js";
import * as images from "./assistant.images.js";
import * as audio from "./assistant.audio.js";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HttpError } from "../../utils/http-error.js";

const id = z.string().uuid();
const listenBody = z.object({ language: z.string().max(10).optional() }); // checked against their preferred languages
const speakBody = z.object({ text: z.string().trim().min(1).max(8000) });
// Files the person attached in the chat, already uploaded (POST /assistant/uploads, assistant.uploads.ts): Kohda only gets their ids.
const attachment = z.object({
  id: z.string().regex(/^up:[\w-]{10,40}$/, "Unknown file."),
  name: z.string().trim().min(1).max(180),
  mimeType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/, "Unknown file type."),
  size: z.number().int().min(0).optional(),
});
const askBody = z.object({ threadId: id.optional(), text: z.string().trim().min(1, "Type a question.").max(4000), attachments: z.array(attachment).max(10).optional() });

// Kohda's settings (kohda/src/kohda/chat/rules.py checks the same fields). null = no limit; a day is a rolling 24 hours.
const cap = z.number().int().min(1).max(10_000).nullable();
const settingsBody = z.object({
  limitsOn: z.boolean(), messagesPerDay: cap, chatsPerDay: cap, messagesPerChat: cap,
  webSearch: z.boolean(), searchesPerQuestion: z.number().int().min(1).max(10), searchesPerDay: cap,
  webFetch: z.boolean(), fetchesPerQuestion: z.number().int().min(1).max(10),
  sandbox: z.boolean().default(true), // code execution in an Anthropic container (kohda/src/kohda/graph/sandbox.py)
  // Sites for search and fetch: "only" these, or "block" these (Anthropic takes one list or the other). A bare site name
  // like zillow.com, which covers its subdomains.
  sitesMode: z.enum(["any", "only", "block"]),
  sites: z.array(z.string().regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "Enter site names like zillow.com (no https://, paths or *).")).max(100),
}).strict().refine(s => s.sitesMode === "any" || s.sites.length > 0, { message: "List at least one site, or allow any site.", path: ["sites"] })
  .refine(s => new Set(s.sites).size === s.sites.length, { message: "A site is listed twice.", path: ["sites"] });

/** The asker's own sign-in, passed to Jarvis's lookups so they see exactly what this person sees. */
const FORWARD = ["cookie", "authorization", "x-spacematch-client"];
function callerOf(req: Request): Caller {
  const headers: Record<string, string> = {};
  for (const name of FORWARD) {
    const value = req.headers[name];
    if (typeof value === "string" && value) headers[name] = value;
  }
  return { user: req.user!, headers };
}

export const assistantRoutes = Router();
assistantRoutes.use(requireAuth);
assistantRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

const days = z.coerce.number().int().min(1).max(365).default(30);
const path = (threadId: string, rest = "") => `/threads/${encodeURIComponent(id.parse(threadId))}${rest}`;

assistantRoutes.get("/status", async (req, res) => {
  if (!kohdaEnabled()) return void res.json(await service.status(req.user!));
  // files: the chat's paperclip (Kohda only; needs file storage).
  res.json({ ...(await kohda<Record<string, unknown>>(req, "GET", "/status")), voice: voice.voiceReady(), files: config.storage.isConfigured });
});
// The chat panel's colors from Kohda's THEME.md (kohda/docs/theme-installation.md); null = the panel's own look.
// Jarvis has no theme, and a Kohda that can't be reached shouldn't break the panel, so problems also give null.
assistantRoutes.get("/theme", async (req, res) => {
  if (!kohdaEnabled()) return void res.json(null);
  res.json(await kohda(req, "GET", "/theme").catch(() => null));
});
assistantRoutes.get("/threads", async (req, res) => {
  res.json(kohdaEnabled() ? await kohda(req, "GET", "/threads") : await service.listThreads(req.user!));
});
assistantRoutes.get("/threads/:id", async (req, res) => {
  res.json(kohdaEnabled() ? await kohda(req, "GET", path(req.params.id)) : await service.getThread(req.user!, id.parse(req.params.id)));
});
assistantRoutes.delete("/threads/:id", async (req, res) => {
  res.json(kohdaEnabled() ? await kohda(req, "DELETE", path(req.params.id)) : await service.deleteThread(req.user!, id.parse(req.params.id)));
});
assistantRoutes.post("/ask", async (req, res) => {
  const body = askBody.parse(req.body);
  if (kohdaEnabled()) return kohdaAnswer(req, res, "/ask", body);
  res.json(await service.ask(callerOf(req), body));
});
// The chat's paperclip: the browser uploads straight to storage, then sends the id with the question.
assistantRoutes.post("/uploads", async (req, res) => { res.status(201).json(await uploads.beginUpload(req.user!, uploads.uploadBody.parse(req.body))); });
// Files picked from the person's own Google Drive (Google's picker in the chat): copied in, returned as attachments.
const fromDriveBody = z.object({ fileIds: z.array(z.string().regex(/^[\w-]{10,200}$/)).min(1).max(10) }).strict();
assistantRoutes.post("/uploads/from-drive", async (req, res) => {
  const { filesToChat } = await import("../drive/drive.service.js");
  res.status(201).json({ items: await filesToChat(req.user!, fromDriveBody.parse(req.body).fileIds) });
});
assistantRoutes.post("/uploads/:id/complete", async (req, res) => { res.json(await uploads.finishUpload(req.user!, String(req.params.id))); });
assistantRoutes.get("/uploads/:id/content", async (req, res) => {
  const image = await images.imageContent(req.user!, z.string().regex(/^[\w-]{10,40}$/, "Unknown file.").parse(req.params.id));
  // An upload never changes, so the browser may keep it (it's the person's own: private).
  res.set({ "Content-Type": image.mimeType, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" }).send(image.body);
});
// A document the person attached, for Kohda to read (it extracts the text). Their own upload only; never shown inline.
const READABLE_DOCUMENT = /^(application\/pdf|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|application\/vnd\.ms-excel|text\/(plain|csv|markdown|tab-separated-values)|application\/(json|csv|zip|x-zip-compressed))$/;
assistantRoutes.get("/uploads/:id/file", async (req, res) => {
  const ref = `up:${z.string().regex(/^[\w-]{10,40}$/, "Unknown file.").parse(req.params.id)}`;
  const { body, upload } = await uploads.readUpload(req.user!, ref, { maxBytes: 20 * 1024 ** 2, types: READABLE_DOCUMENT, what: "document" });
  res.set({ "Content-Type": "application/octet-stream", "X-File-Type": upload.mimeType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "attachment", "Content-Security-Policy": "default-src 'none'; sandbox" }).send(body);
});
assistantRoutes.post("/images", async (req, res) => { res.status(201).json(await images.makeImage(req.user!, images.imageBody.parse(req.body))); });
assistantRoutes.post("/audio", async (req, res) => { res.status(201).json(await audio.makeAudio(req.user!, audio.audioBody.parse(req.body))); });
assistantRoutes.post("/files", async (req, res) => { res.status(201).json(await audio.saveSandboxFile(req.user!, audio.sandboxFileBody.parse(req.body))); });
// Any upload of theirs, to save or play: always a download (never shown as a page), streamed part by part.
assistantRoutes.get("/uploads/:id/download", async (req, res) => {
  const up = await uploads.chatUpload(req.user!, `up:${z.string().regex(/^[\w-]{10,40}$/, "Unknown file.").parse(req.params.id)}`);
  const ascii = up.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  res.set({ "Content-Type": "application/octet-stream", "X-File-Type": up.mimeType, "Content-Length": String(up.size), "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(up.name)}` });
  await pipeline(Readable.fromWeb(uploads.uploadStream(up) as import("node:stream/web").ReadableStream<Uint8Array>), res);
});
assistantRoutes.post("/listen", async (req, res) => { res.json(await voice.listenSession(req.user!, listenBody.parse(req.body ?? {}).language)); });
assistantRoutes.post("/speak", async (req, res) => {
  const audio = await voice.speak(speakBody.parse(req.body).text);
  res.set("Content-Type", "audio/mpeg").send(audio);
});
assistantRoutes.get("/admin/voice", requireRole("admin"), async (_req, res) => { res.json(await voice.platformVoice()); });
assistantRoutes.post("/admin/voice", requireRole("admin"), async (req, res) => { res.status(202).json(await voice.startPlatformVoice(req.user!, voice.platformVoiceBody.parse(req.body))); });
assistantRoutes.delete("/admin/voice", requireRole("admin"), async (req, res) => { res.json(await voice.removePlatformVoice(req.user!)); });
assistantRoutes.post("/threads/:id/confirm", async (req, res) => {
  if (kohdaEnabled()) return kohdaAnswer(req, res, path(req.params.id, "/confirm"));
  res.json(await service.confirm(callerOf(req), id.parse(req.params.id)));
});
assistantRoutes.post("/threads/:id/cancel", async (req, res) => {
  res.json(kohdaEnabled() ? await kohda(req, "POST", path(req.params.id, "/cancel")) : await service.cancel(req.user!, id.parse(req.params.id)));
});
assistantRoutes.get("/admin/actions", requireRole("admin"), async (req, res) => {
  res.json(kohdaEnabled() ? await kohda(req, "GET", "/admin/actions") : { rows: await service.actionLog() });
});
assistantRoutes.get("/admin/usage", requireRole("admin"), async (req, res) => {
  const d = days.parse(req.query.days ?? undefined);
  res.json(kohdaEnabled() ? await kohda(req, "GET", `/admin/usage?days=${d}`) : await service.usage(d));
});
const needKohda = () => { if (!kohdaEnabled()) throw new HttpError(503, "kohda_off", "Kohda isn't connected (set KOHDA_URL and KOHDA_SERVICE_KEY on the backend)."); };

// ---- Kohda knowledge (RAG): the person's own memories, answer feedback, and the admin Knowledge page ----
// Kohda checks everything again (its own service key + who is asking); these routes only pass on what's allowed.
const memoryId = z.string().regex(/^mem_[a-f0-9]{20}$/, "Unknown note.");
const memoryBody = z.object({ content: z.string().trim().min(1).max(300), type: z.enum(["note", "preference", "decision", "style", "workflow"]).optional() }).strict();
const feedbackBody = z.object({ threadId: id, messageId: z.string().max(80).optional(), rating: z.union([z.literal(1), z.literal(-1)]), comment: z.string().max(2000).optional() }).strict();
assistantRoutes.get("/memories", async (req, res) => { needKohda(); res.json(await kohda(req, "GET", "/memories")); });
assistantRoutes.patch("/memories/:id", async (req, res) => {
  needKohda();
  res.json(await kohda(req, "PATCH", `/memories/${memoryId.parse(req.params.id)}`, memoryBody.parse(req.body)));
});
assistantRoutes.delete("/memories/:id", async (req, res) => { needKohda(); res.json(await kohda(req, "DELETE", `/memories/${memoryId.parse(req.params.id)}`)); });
assistantRoutes.delete("/memories", async (req, res) => { needKohda(); res.json(await kohda(req, "DELETE", "/memories")); });
assistantRoutes.post("/feedback", async (req, res) => { needKohda(); res.json(await kohda(req, "POST", "/feedback", feedbackBody.parse(req.body))); });

// Admin Knowledge page: /assistant/admin/rag/<path> → Kohda /admin/rag/<path>. Only these method + path pairs pass
// (the rest of Kohda's knowledge admin is its kohda-rag command line).
const RAG_ROUTES: Array<[string, RegExp]> = [
  ["GET", /^status$/],
  ["GET", /^sources$/],
  ["POST", /^sources\/src_[a-f0-9]{20}\/sync$/],
  ["GET", /^documents$/],
  ["POST", /^documents\/upload$/],
  ["DELETE", /^documents\/doc_[a-f0-9]{20}$/],
];
const RAG_QUERY = ["days", "source", "status", "q", "offset"];
assistantRoutes.all("/admin/rag/*rest", requireRole("admin"), async (req, res) => {
  needKohda();
  const rest = ([] as string[]).concat((req.params as { rest?: string | string[] }).rest ?? []).join("/");
  const method = req.method as "GET" | "POST" | "DELETE";
  if (!RAG_ROUTES.some(([m, path]) => m === method && path.test(rest))) throw new HttpError(404, "not_found", "Not found.");
  const query = new URLSearchParams();
  for (const key of RAG_QUERY) {
    const value = req.query[key];
    if (typeof value === "string" && value.length <= 200) query.set(key, value);
  }
  const qs = query.size ? `?${query}` : "";
  res.json(await kohda(req, method, `/admin/rag/${rest}${qs}`, method === "GET" || method === "DELETE" ? undefined : (req.body ?? {})));
});
assistantRoutes.get("/admin/settings", requireRole("admin"), async (req, res) => {
  needKohda();
  res.json(await kohda(req, "GET", "/admin/settings"));
});
assistantRoutes.put("/admin/settings", requireRole("admin"), async (req, res) => {
  needKohda();
  res.json(await kohda(req, "PUT", "/admin/settings", settingsBody.parse(req.body)));
});
