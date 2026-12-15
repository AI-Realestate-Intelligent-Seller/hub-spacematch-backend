// /api/v1/assistant (signed in): the Hub assistant. With KOHDA_URL + KOHDA_SERVICE_KEY set, chats run in Kohda
// (kohda/, FastAPI + LangGraph) and these routes pass them through (kohda.client.ts); otherwise Jarvis runs here.
// The mic and read-aloud (listen/speak) always run here. ask and confirm stream with Accept: text/event-stream
// (events text, steps, then done with the thread).
//   GET    /assistant/status          → { enabled, name, dailyLimit, usedToday }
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
//   POST   /assistant/listen { language? } → { url }   (single-use ElevenLabs live-transcription socket for the mic)
//   POST   /assistant/speak { text }  → audio/mpeg (an answer read aloud)
//   GET    /assistant/uploads/:id/content  → an image the person attached or Kohda made (theirs only), for the chat and Kohda
//   POST   /assistant/images { prompt, upload?, name? } → a new upload: the attached image edited, or a new image (Gemini)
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
import { HttpError } from "../../utils/http-error.js";

const id = z.string().uuid();
const listenBody = z.object({ language: z.enum(voice.LISTEN_LANGUAGES).default("auto") });
const speakBody = z.object({ text: z.string().trim().min(1).max(8000) });
// Files the person attached in the chat, already uploaded (POST /assistant/uploads, assistant.uploads.ts): Kohda only gets their ids.
const attachment = z.object({
  id: z.string().regex(/^up:[\w-]{10,40}$/, "Unknown file."),
  name: z.string().trim().min(1).max(180),
  mimeType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/, "Unknown file type."),
  size: z.number().int().min(0).optional(),
});
const askBody = z.object({ threadId: id.optional(), text: z.string().trim().min(1, "Type a question.").max(4000), attachments: z.array(attachment).max(10).optional() });

// Kohda's settings (kohda/src/kohda/rules.py checks the same fields). null = no limit; a day is a rolling 24 hours.
const cap = z.number().int().min(1).max(10_000).nullable();
const settingsBody = z.object({
  limitsOn: z.boolean(), messagesPerDay: cap, chatsPerDay: cap, messagesPerChat: cap,
  webSearch: z.boolean(), searchesPerQuestion: z.number().int().min(1).max(10), searchesPerDay: cap,
  webFetch: z.boolean(), fetchesPerQuestion: z.number().int().min(1).max(10),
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
assistantRoutes.post("/images", async (req, res) => { res.status(201).json(await images.makeImage(req.user!, images.imageBody.parse(req.body))); });
assistantRoutes.post("/listen", async (req, res) => { res.json(await voice.listenSession(listenBody.parse(req.body ?? {}).language)); });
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
assistantRoutes.get("/admin/settings", requireRole("admin"), async (req, res) => {
  needKohda();
  res.json(await kohda(req, "GET", "/admin/settings"));
});
assistantRoutes.put("/admin/settings", requireRole("admin"), async (req, res) => {
  needKohda();
  res.json(await kohda(req, "PUT", "/admin/settings", settingsBody.parse(req.body)));
});
