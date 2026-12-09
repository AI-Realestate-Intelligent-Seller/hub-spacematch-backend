// /api/v1/assistant (signed in): the Hub assistant. With KOHDA_URL + KOHDA_SERVICE_KEY set, chats run in Kohda
// (kohda/, FastAPI + LangGraph) and these routes pass them through (kohda.client.ts); otherwise Jarvis runs here.
// The mic and read-aloud (listen/speak) always run here.
//   GET    /assistant/status          → { enabled, name, dailyLimit, usedToday }
//   GET    /assistant/threads         → [{ id, title, updatedAt }]   (this person's last 30 chats)
//   GET    /assistant/threads/:id     → { id, title, messages }
//   POST   /assistant/ask { threadId?, text } → { id, title, messages, pending }   (answer included)
//   POST   /assistant/threads/:id/confirm  → runs the actions waiting for Confirm, then the answer
//   POST   /assistant/threads/:id/cancel   → nothing runs
//   GET    /assistant/admin/actions   (admins) every action Jarvis proposed and what happened
//   GET    /assistant/admin/usage?days=30   (admins) questions, tokens and estimated cost per person
//   DELETE /assistant/threads/:id
//   POST   /assistant/listen          → { url }   (single-use ElevenLabs live-transcription socket for the mic)
//   POST   /assistant/speak { text }  → audio/mpeg (an answer read aloud)
import type { Request } from "express";
import { Router } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import type { Caller } from "./assistant.tools.js";
import * as service from "./assistant.service.js";
import * as voice from "./assistant.voice.js";
import { kohda, kohdaEnabled } from "./kohda.client.js";

const id = z.string().uuid();
const speakBody = z.object({ text: z.string().trim().min(1).max(8000) });
// Files the person attached in the chat, already uploaded through Reel Studio (POST /reel-studio/assets): Kohda only gets their ids.
const attachment = z.object({
  id: z.string().regex(/^hub:[\w-]{1,64}$/, "Unknown file."),
  name: z.string().trim().min(1).max(180),
  mimeType: z.string().regex(/^(video|audio|image)\/[\w.+-]+$/, "Only videos, photos and audio can be attached."),
  size: z.number().int().min(0).optional(),
});
const askBody = z.object({ threadId: id.optional(), text: z.string().trim().min(1, "Type a question.").max(4000), attachments: z.array(attachment).max(10).optional() });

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
  // files: the chat's paperclip (Kohda only; uploads need Reel Studio's file storage).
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
  res.json(kohdaEnabled() ? await kohda(req, "POST", "/ask", body) : await service.ask(callerOf(req), body));
});
assistantRoutes.post("/listen", async (_req, res) => { res.json(await voice.listenSession()); });
assistantRoutes.post("/speak", async (req, res) => {
  const audio = await voice.speak(speakBody.parse(req.body).text);
  res.set("Content-Type", "audio/mpeg").send(audio);
});
assistantRoutes.post("/threads/:id/confirm", async (req, res) => {
  res.json(kohdaEnabled() ? await kohda(req, "POST", path(req.params.id, "/confirm")) : await service.confirm(callerOf(req), id.parse(req.params.id)));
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
