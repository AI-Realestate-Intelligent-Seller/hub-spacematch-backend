// Audio Kohda makes for the person (POST /assistant/audio), saved as a new chat upload of theirs ("up:<id>") that the
// chat plays and offers to download. One provider, ElevenLabs:
//   speak: text-to-speech in the Hub's read-aloud voice (the ElevenLabs key the mic and read-aloud already use);
//   sing:  a song with music and vocals from ElevenLabs Music (paid plan, its own key: ELEVEN_LABS_MUSIC_KEY).
//          Until that key is set, "sing" answers 501 and Kohda offers the spoken version instead.
// Kohda asks for Confirm before each one (it costs ElevenLabs credits), like images.
// Files Kohda's sandbox made (POST /assistant/files, Kohda's own call, never the model's) are saved the same way.
import { z } from "zod";
import { config } from "../../config/index.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, HttpError } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { saveUpload } from "./assistant.uploads.js";
import { speak, voiceReady } from "./assistant.voice.js";

const MAX_SPOKEN = 2500;
const MUSIC_URL = "https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128";
const MUSIC_TIMEOUT_MS = 200_000; // composing takes a while; stays inside the chat's 285 s answer limit (kohda.client.ts)

export const audioBody = z.object({
  mode: z.enum(["speak", "sing"]),
  /** What is said, or the song's lyrics. */
  text: z.string().trim().min(1, "Give the words to say or sing.").max(3000),
  /** For singing: genre, mood, tempo, voice, language ("upbeat Punjabi pop, male vocals, dhol"). */
  style: z.string().trim().min(3).max(400).optional(),
  /** For singing: how long the song is. */
  seconds: z.number().int().min(10).max(180).optional(),
  /** File name for the result, without the extension. */
  name: z.string().trim().min(1).max(100).optional(),
}).strict().superRefine((v, ctx) => {
  if (v.mode === "speak" && v.text.length > MAX_SPOKEN) ctx.addIssue({ code: "custom", path: ["text"], message: `Spoken audio is at most ${MAX_SPOKEN} characters.` });
  if (v.mode === "sing" && !v.style) ctx.addIssue({ code: "custom", path: ["style"], message: "Say the song's style (genre, mood, voice, language)." });
});

export const musicReady = () => Boolean(config.assistant.musicKey);
export const audioReady = () => ({ speak: voiceReady(), sing: musicReady() });

const fileBase = (name: string) => name.replace(/\.[^.]+$/, "").replace(/[^\w .-]+/g, "").trim().slice(0, 90);

/** POST /assistant/audio: the MP3, saved as the person's upload. */
export async function makeAudio(actor: AuthUser, input: z.infer<typeof audioBody>) {
  let data: Buffer;
  if (input.mode === "sing") {
    if (!musicReady()) throw new HttpError(501, "music_not_set_up", "Singing with music isn't set up yet (no ElevenLabs Music key). The words can be spoken instead (mode \"speak\").");
    data = await compose(input.text, input.style!, input.seconds ?? 60);
  } else {
    if (!voiceReady()) throw new HttpError(501, "not_configured", "Voice isn't set up: the ElevenLabs key is missing.");
    data = await speak(input.text);
  }
  const base = (input.name && fileBase(input.name)) || (input.mode === "sing" ? "song" : "voice");
  const saved = await saveUpload(actor, { name: `${base}.mp3`, mimeType: "audio/mpeg" }, new Blob([new Uint8Array(data)]).stream());
  logger.info("kohda audio: made", { mode: input.mode, bytes: data.length });
  return { ...saved, audio: true, mode: input.mode };
}

/** The prompt ElevenLabs Music gets: the style, then the lyrics to sing word for word. */
export function musicPrompt(lyrics: string, style: string): string {
  return `${style.trim()}\n\nSing these lyrics exactly:\n${lyrics.trim()}`;
}

async function compose(lyrics: string, style: string, seconds: number): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetch(MUSIC_URL, {
      method: "POST",
      headers: { "xi-api-key": config.assistant.musicKey!, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ prompt: musicPrompt(lyrics, style), music_length_ms: seconds * 1000, model_id: config.assistant.musicModel }),
      signal: AbortSignal.timeout(MUSIC_TIMEOUT_MS),
    });
  } catch (error) {
    logger.warn("ElevenLabs Music unreachable", { error: String(error) });
    throw new HttpError(502, "upstream_unreachable", "Can't reach ElevenLabs Music right now. Try again.");
  }
  if (!res.ok) throw musicError(res.status, await res.text().catch(() => ""));
  return Buffer.from(await res.arrayBuffer());
}

/** ElevenLabs' answer → what Kohda tells the person. A refused prompt (e.g. copyrighted lyrics or an artist's name)
 *  comes back with ElevenLabs' suggested rewrite when it gives one. */
export function musicError(status: number, body: string): HttpError {
  logger.warn("ElevenLabs Music refused", { status, body: body.slice(0, 400) });
  let detail: unknown;
  try { detail = (JSON.parse(body) as { detail?: unknown }).detail; } catch { /* not JSON */ }
  const d = (detail && typeof detail === "object" && !Array.isArray(detail) ? detail : {}) as { status?: string; message?: string; data?: { prompt_suggestion?: string } };
  if (status === 401 || status === 403) return new HttpError(502, "upstream_refused", "ElevenLabs refused the Music key (Music needs a paid ElevenLabs plan).");
  if (status === 429 || /quota|credit/i.test(body)) return new HttpError(502, "upstream_limited", "ElevenLabs Music is busy or out of credit. Try again later.");
  if (status === 400 || status === 422) {
    if (d.status && /prompt|copyright|lyrics|tos/i.test(d.status)) {
      const tip = d.data?.prompt_suggestion ? ` Suggested instead: ${d.data.prompt_suggestion.slice(0, 600)}` : "";
      return new HttpError(422, "audio_refused", `ElevenLabs wouldn't make this song (${d.status}${d.message ? `: ${d.message}` : ""}). Write original lyrics and don't name real artists or songs.${tip}`);
    }
    return badRequest(`ElevenLabs Music didn't accept the request: ${(d.message ?? body).toString().slice(0, 400)}`);
  }
  return new HttpError(502, "upstream_refused", `Couldn't make the song (ElevenLabs ${status}).`);
}

// ---------- Files from Kohda's sandbox ----------

/** 8 MB at most: the JSON (base64) has to fit the 12 MB body limit on this route (app.ts). */
const MAX_SANDBOX_BYTES = 8 * 1024 ** 2;
const MIME = /^[\w.+-]+\/[\w.+-]+$/;

export const sandboxFileBody = z.object({
  name: z.string().trim().min(1).max(180),
  mimeType: z.string().trim().regex(MIME).max(120),
  data: z.string().min(1).max(Math.ceil(MAX_SANDBOX_BYTES / 3) * 4 + 4),
}).strict();

/** POST /assistant/files: a file the sandbox made, saved as the person's upload. */
export async function saveSandboxFile(actor: AuthUser, input: z.infer<typeof sandboxFileBody>) {
  const data = Buffer.from(input.data, "base64");
  if (!data.length) throw badRequest("The file is empty.");
  if (data.length > MAX_SANDBOX_BYTES) throw badRequest("The file is too big (8 MB max).");
  const name = input.name.split(/[\\/]/).pop()!.replace(/[^\w .()-]+/g, "_").slice(0, 180) || "file";
  return saveUpload(actor, { name, mimeType: input.mimeType }, new Blob([new Uint8Array(data)]).stream(), MAX_SANDBOX_BYTES);
}
