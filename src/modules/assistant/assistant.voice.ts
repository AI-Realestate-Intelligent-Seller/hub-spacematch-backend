// Jarvis by voice: the mic button (ElevenLabs live transcription, same as Voice Fill) and read-aloud
// (ElevenLabs text-to-speech). Both use the Voice Fill ElevenLabs key; the key never reaches the browser.
// Read-aloud speaks in the Hub's read-aloud voice when an admin has made one (Admin panel › Settings) and it's ready;
// otherwise, or if that voice fails, in the default voice (ASSISTANT_VOICE_ID).
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, HttpError, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { enqueue } from "../jobs/job.service.js";
import { deleteVoiceAt, fishSpeak, getPlatformVoice, REEL_CLONE, savePlatformVoice } from "../reel-studio/reel-voice.js";
import { reelAssets } from "../reel-studio/reel.model.js";
import { scribeSessionUrl } from "../voice-fill/voice-fill.service.js";
import { cleanLanguages, type LanguageCode } from "../../shared/languages.js";
import { findUserById } from "../users/user.repository.js";

const MAX_SPOKEN = 2500;

export const voiceReady = () => Boolean(config.voiceFill.elevenLabsKey);

function key(): string {
  const k = config.voiceFill.elevenLabsKey;
  if (!k) throw new HttpError(501, "not_configured", "Voice isn't set up: the ElevenLabs key is missing.");
  return k;
}

/** ElevenLabs' code where it differs from ours (Tagalog is listed as Filipino). */
const SCRIBE_CODE: Partial<Record<LanguageCode, string>> = { tl: "fil" };

/** What the mic may transcribe, from the person's preferred languages (Settings › Profile), main first:
 *  - one picked on the chat's language button (if it's theirs): only that language;
 *  - otherwise: ElevenLabs detects the language, but only among theirs (secondary_languages). Open detection could
 *    write anything, e.g. spoken Urdu in Hindi letters; with Urdu chosen and Hindi not, it stays Urdu. */
export function listenLanguages(asked: string | undefined, preferred: readonly string[] | null | undefined): LanguageCode[] {
  const mine = cleanLanguages(preferred);
  const picked = mine.find(code => code === asked);
  return picked ? [picked] : mine;
}

/** A single-use WebSocket URL for the mic button, limited to the person's preferred languages. */
export async function listenSession(user: AuthUser, asked?: string) {
  const [main, ...others] = listenLanguages(asked, (await findUserById(user.id))?.preferredLanguages).map(c => SCRIBE_CODE[c] ?? c);
  return scribeSessionUrl(key(), { languageCode: main, secondaryLanguages: others, vadSilenceSeconds: 1.2 });
}

/** The usual (fast, half-price) model can't speak Urdu, so text in Urdu script is read by Eleven v3. */
const URDU_TTS_MODEL = "eleven_v3";
export const ttsModelFor = (text: string) => (/[\u0600-\u06FF]/.test(text) ? URDU_TTS_MODEL : config.assistant.ttsModel);

/** Chat formatting → something that sounds right when read out. */
export function speakable(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^#{1,4}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\(\/[a-z0-9/-]*\)/gi, "") // "(/appointments)" page paths
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, MAX_SPOKEN);
}

/** MP3 of the text: in the Hub's read-aloud voice when it's ready, otherwise (or if it fails) in the default voice. */
export async function speak(text: string): Promise<Buffer> {
  const input = speakable(text);
  if (!input) throw new HttpError(400, "bad_request", "Nothing to read out.");
  const custom = await getPlatformVoice().catch(() => null);
  if (custom?.status === "ready" && custom.voiceId) {
    try {
      if (custom.provider === "fish") {
        if (config.reelStudio.fishKey) return await fishSpeak(input, custom.voiceId, AbortSignal.timeout(30_000));
      } else if (config.voiceFill.elevenLabsKey) {
        return await elevenLabsSpeak(input, custom.voiceId);
      }
    } catch (error) {
      logger.warn("Read-aloud voice failed, using the default voice", { provider: custom.provider ?? "elevenlabs", error: String(error) });
    }
  }
  return elevenLabsSpeak(input, config.assistant.voiceId);
}

async function elevenLabsSpeak(input: string, voiceId: string): Promise<Buffer> {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_64`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "xi-api-key": key(), "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text: input, model_id: ttsModelFor(input) }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    logger.warn("Assistant speech unreachable", { error: String(error) });
    throw new HttpError(502, "upstream_unreachable", "Can't reach the voice service. Try again.");
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    logger.warn("Assistant speech refused", { status: res.status, body: body.slice(0, 300) });
    if (res.status === 401 || res.status === 403) throw new HttpError(502, "upstream_refused", "ElevenLabs refused the key.");
    if (res.status === 429 || /quota|credit/i.test(body)) throw new HttpError(502, "upstream_limited", "The voice service is busy or out of credit. Try again later.");
    throw new HttpError(502, "upstream_refused", `Couldn't read that out (ElevenLabs ${res.status}).`);
  }
  return Buffer.from(await res.arrayBuffer());
}

// ---------- The Hub's read-aloud voice (Admin panel › Settings, admins only) ----------

export const platformVoiceBody = z.object({
  assetId: z.string().regex(/^(hub:)?[\w-]{1,64}$/),
  name: z.string().trim().min(2).max(60),
  consent: z.literal(true, { error: "Confirm that the speaker agreed to their voice being used for read aloud." }),
});

/** ElevenLabs gives no speech once the month's credits are used, in any voice: say so, instead of the browser's voice
 *  taking over with no reason given. Null = fine, or it couldn't be checked. */
async function creditProblem(): Promise<string | null> {
  const k = config.voiceFill.elevenLabsKey;
  if (!k) return null;
  try {
    const res = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": k }, signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    return outOfCredits(await res.json());
  } catch {
    return null;
  }
}

export function outOfCredits(s: { character_count?: number; character_limit?: number; next_character_count_reset_unix?: number | null }): string | null {
  if (!s.character_limit || (s.character_count ?? 0) < s.character_limit) return null;
  const at = s.next_character_count_reset_unix;
  const day = at ? new Date(at * 1000).toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "long", day: "numeric" }) : null;
  return `The ElevenLabs account has used all its credits${day ? ` until ${day}` : ""}, so read aloud falls back to each device's own voice for everyone. Add credits at ElevenLabs to bring this voice back sooner.`;
}

/** What the Read-aloud voice section shows. */
export async function platformVoice() {
  const [rec, credits] = await Promise.all([getPlatformVoice(), creditProblem()]);
  const provider = config.reelStudio.cloneProvider;
  return {
    problem: rec?.provider === "fish" ? null : credits,
    available: !!provider, provider,
    voice: rec ? { status: rec.status, name: rec.name, error: rec.error, updatedAt: rec.updatedAt, ready: rec.status === "ready", provider: rec.provider ?? "elevenlabs" } : null,
  };
}

/** Starts making the voice from a recording the admin uploaded (Reel Studio upload). The reel worker does the work
 *  and deletes the recording; read aloud keeps the default voice until it's ready. */
export async function startPlatformVoice(actor: AuthUser, input: z.infer<typeof platformVoiceBody>) {
  const provider = config.reelStudio.cloneProvider;
  if (!provider) throw serviceUnavailable("Voice cloning is not configured.");
  const owner = actor.email.toLowerCase();
  const assetId = input.assetId.replace(/^hub:/, "");
  const [asset] = await getOrm().select().from(reelAssets).where(and(eq(reelAssets.id, assetId), eq(reelAssets.owner, owner), eq(reelAssets.ready, 1)));
  if (!asset) throw badRequest("Upload the recording first.");
  const prev = await getPlatformVoice();
  if (prev?.status === "cloning") throw conflict("The voice is already being created. Give it a minute.");
  await savePlatformVoice({
    status: "cloning", name: input.name, provider, consentAt: Date.now(), consentBy: owner, sampleAssetId: assetId,
    replacing: prev?.voiceId, replacingProvider: prev?.provider, updatedAt: Date.now(),
  }, actor.email);
  await enqueue(REEL_CLONE, { owner, assetId, platform: true });
  return platformVoice();
}

/** Removes the read-aloud voice (from the voice service too). Read aloud goes back to the default voice. */
export async function removePlatformVoice(actor: AuthUser) {
  const rec = await getPlatformVoice();
  if (rec?.voiceId) await deleteVoiceAt(rec.provider, rec.voiceId);
  if (rec?.replacing) await deleteVoiceAt(rec.replacingProvider, rec.replacing);
  await savePlatformVoice(null, actor.email);
  return { ok: true };
}
