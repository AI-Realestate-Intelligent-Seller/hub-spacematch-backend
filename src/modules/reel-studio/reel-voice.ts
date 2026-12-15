// "My voice": an agent clones their own voice from a short recording, with recorded consent, and can then pick
// "My voice" in Reel Studio. Two services (config.reelStudio.cloneProvider):
//  - fish (Fish Audio, free model): text-to-speech only, so the reel is DUBBED sentence by sentence (reel-render.ts);
//  - elevenlabs (Starter plan+): the original recording is re-voiced, keeping the speaker's exact timing.
// The API saves the request and queues a job; the reel worker (it has ffmpeg) extracts clean audio from the upload,
// which may be a video, creates the voice, and deletes the recording.
import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { deleteObject, signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import { logger } from "../../utils/logger.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { reelAssets } from "./reel.model.js";

const run = promisify(execFile);

/**
 * How long an audio file plays, in seconds (0 if it can't be told). ffprobe's container duration first; some builds
 * and files give none ("N/A"), so then the stream's, and last the time ffmpeg reaches decoding the whole file.
 */
export async function audioSeconds(file: string): Promise<number> {
  for (const entry of ["format=duration", "stream=duration"]) {
    const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", entry, "-of", "csv=p=0", file]).catch(() => ({ stdout: "" }));
    const seconds = Math.max(0, ...String(stdout).split(/\s+/).map(Number).filter(Number.isFinite));
    if (seconds > 0) return seconds;
  }
  const { stderr } = await run("ffmpeg", ["-nostdin", "-hide_banner", "-i", file, "-vn", "-f", "null", "-"], { maxBuffer: 8 * 1024 * 1024 })
    .catch((error: { stderr?: string }) => ({ stderr: error.stderr ?? "" }));
  const times = [...String(stderr).matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const last = times.at(-1);
  return last ? Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]) : 0;
}
export const REEL_CLONE = "reelStudio.cloneVoice";

export type VoiceProvider = "fish" | "elevenlabs";
export type VoiceRecord = {
  status: "cloning" | "ready" | "failed";
  name: string;
  provider?: VoiceProvider; // missing on records made before Fish support = elevenlabs
  voiceId?: string;
  /** The previous voice, removed from its service once the new one is ready. */
  replacing?: string;
  replacingProvider?: VoiceProvider;
  error?: string;
  consentAt: number;
  consentBy: string;
  sampleAssetId?: string;
  updatedAt: number;
};

const key = (owner: string) => `myVoice:${owner.toLowerCase()}`;
export async function getVoice(owner: string): Promise<VoiceRecord | null> {
  const value = await getSetting<VoiceRecord | false | null>(key(owner), null);
  return value && typeof value === "object" && "status" in value ? value : null;
}
/** Settings values can't be null, so "no voice" is stored as false. */
export const saveVoice = (owner: string, rec: VoiceRecord | null, by: string) => setSetting(key(owner), rec ?? false, by);

// The Hub's read-aloud voice (Admin panel › Settings): one voice for the whole team, used by Kohda's read aloud.
// Made by the same clone job as "My voice"; the recording is uploaded by an admin and deleted afterwards.
const PLATFORM_KEY = "readAloud:voice";
export async function getPlatformVoice(): Promise<VoiceRecord | null> {
  const value = await getSetting<VoiceRecord | false | null>(PLATFORM_KEY, null);
  return value && typeof value === "object" && "status" in value ? value : null;
}
export const savePlatformVoice = (rec: VoiceRecord | null, by: string) => setSetting(PLATFORM_KEY, rec ?? false, by);

/** Turns ElevenLabs' error body into something an agent can act on. */
function cloneError(status: number, body: string): string {
  const text = body.toLowerCase();
  if (text.includes("instant_voice_cloning") || text.includes("can_not_use") || text.includes("subscription") || text.includes("upgrade")) {
    return "Your ElevenLabs plan doesn't include voice cloning. It needs the Starter plan or higher.";
  }
  if (text.includes("voice_limit") || text.includes("maximum amount of custom voices")) return "The ElevenLabs account has no free voice slots. Remove an unused voice there and try again.";
  if (status === 401) return "ElevenLabs rejected the API key.";
  if (text.includes("too short") || text.includes("duration")) return "The recording is too short. Record at least one minute of natural speech.";
  return `ElevenLabs couldn't create the voice (${status}).`;
}

const FISH = "https://api.fish.audio";
const fishHeaders = () => ({ Authorization: `Bearer ${config.reelStudio.fishKey ?? ""}` });

function fishError(status: number, body: string): string {
  const text = body.toLowerCase();
  if (status === 401 || status === 403) return "Fish Audio rejected the API key.";
  if (status === 402 || text.includes("balance") || text.includes("credit")) return "The Fish Audio account has no free usage left for this. Check its plan.";
  if (status === 429) return "Fish Audio is busy right now. Try again in a few minutes.";
  return `Fish Audio couldn't create the voice (${status}).`;
}

/** Fish Audio voice model from one clean sample ("fast" training takes seconds). Returns its id (used as reference_id). */
async function createFishVoice(sample: Buffer, name: string, description: string): Promise<string> {
  const form = new FormData();
  form.append("type", "tts");
  form.append("title", name);
  form.append("description", description);
  form.append("visibility", "private");
  form.append("train_mode", "fast");
  form.append("enhance_audio_quality", "true");
  form.append("voices", new Blob([new Uint8Array(sample)], { type: "audio/mpeg" }), "sample.mp3");
  const res = await fetch(`${FISH}/model`, { method: "POST", headers: fishHeaders(), body: form });
  const body = await res.text();
  if (!res.ok) throw new VoiceError(fishError(res.status, body), body);
  const created = JSON.parse(body) as { _id?: string; state?: string };
  if (!created._id) throw new VoiceError("Fish Audio didn't return a voice.", body);
  for (let i = 0; created.state !== "trained" && i < 30; i++) {
    if (created.state === "failed") throw new VoiceError("Fish Audio couldn't learn the voice from that recording. Try a clearer one.", body);
    await new Promise(r => setTimeout(r, 2000));
    const poll = await fetch(`${FISH}/model/${encodeURIComponent(created._id)}`, { headers: fishHeaders() });
    if (poll.ok) created.state = ((await poll.json()) as { state?: string }).state;
  }
  if (created.state !== "trained") throw new VoiceError("Fish Audio is still preparing the voice. Try again shortly.", "timeout");
  return created._id;
}

/** Speaks text in a Fish Audio voice (MP3). Used to dub reels with "My voice". */
export async function fishSpeak(text: string, voiceId: string, signal: AbortSignal): Promise<Buffer> {
  if (!config.reelStudio.fishKey) throw new Error("Fish Audio is not configured.");
  const res = await fetch(`${FISH}/v1/tts`, {
    method: "POST", signal,
    headers: { ...fishHeaders(), "Content-Type": "application/json", model: config.reelStudio.fishModel },
    body: JSON.stringify({ text, reference_id: voiceId, format: "mp3", mp3_bitrate: 128, sample_rate: 44100, latency: "normal" }),
  });
  if (!res.ok) throw new Error(`Fish Audio speech failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return Buffer.from(await res.arrayBuffer());
}

class VoiceError extends Error {
  constructor(message: string, readonly detail: string) { super(message); }
}

/** Removes a cloned voice from whichever service made it. */
export async function deleteVoiceAt(provider: VoiceProvider | undefined, voiceId: string) {
  if (provider === "fish") {
    if (!config.reelStudio.fishKey) return;
    const res = await fetch(`${FISH}/model/${encodeURIComponent(voiceId)}`, { method: "DELETE", headers: fishHeaders() }).catch(() => null);
    if (res && !res.ok && res.status !== 404) logger.warn("Fish voice delete failed", { voiceId, status: res.status });
    return;
  }
  await deleteElevenLabsVoice(voiceId);
}

export async function deleteElevenLabsVoice(voiceId: string) {
  const apiKey = config.reelStudio.scribeKey;
  if (!apiKey) return;
  const res = await fetch(`https://api.elevenlabs.io/v1/voices/${encodeURIComponent(voiceId)}`, { method: "DELETE", headers: { "xi-api-key": apiKey } }).catch(() => null);
  if (res && !res.ok && res.status !== 404) logger.warn("ElevenLabs voice delete failed", { voiceId, status: res.status });
}

/** Worker job: recording → clean mono MP3 → ElevenLabs voice. The recording is always deleted afterwards. */
export async function cloneVoiceJob(payload: Record<string, unknown>) {
  const owner = String(payload.owner ?? "").toLowerCase(); // who uploaded the recording
  const assetId = String(payload.assetId ?? "");
  const platform = payload.platform === true; // the Hub's read-aloud voice instead of the uploader's "My voice"
  const store = (next: VoiceRecord, by: string) => (platform ? savePlatformVoice(next, by) : saveVoice(owner, next, by));
  const rec = platform ? await getPlatformVoice() : await getVoice(owner);
  if (!rec || rec.status !== "cloning" || rec.sampleAssetId !== assetId) return; // cancelled or replaced meanwhile
  const [asset] = await getOrm().select().from(reelAssets).where(and(eq(reelAssets.id, assetId), eq(reelAssets.owner, owner)));
  const fail = async (error: string) => store({ ...rec, status: "failed", error, sampleAssetId: undefined, updatedAt: Date.now() }, "worker");
  const dir = await mkdtemp(join(tmpdir(), "hub-voice-"));
  try {
    if (!asset?.ready) return await fail("The recording upload didn't finish. Upload it again.");
    const provider: VoiceProvider = rec.provider ?? "elevenlabs";
    const apiKey = provider === "fish" ? config.reelStudio.fishKey : config.reelStudio.scribeKey;
    if (!apiKey) return await fail(`${provider === "fish" ? "Fish Audio" : "ElevenLabs"} isn't configured on the worker.`);
    const source = join(dir, "source");
    for (let part = 0; part < asset.parts; part++) {
      const res = await fetch(await signedDownloadUrl(`reels/assets/${asset.id}/${part}`));
      if (!res.ok || !res.body) return await fail("The recording couldn't be downloaded. Upload it again.");
      await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(source, { flags: part ? "a" : "w" }));
    }
    const sample = join(dir, "sample.mp3");
    await run("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-y", "-i", source, "-vn", "-ac", "1", "-ar", "44100", "-t", provider === "fish" ? "90" : "240",
      "-af", "highpass=f=70,loudnorm=I=-18:TP=-2", "-b:a", "128k", sample], { maxBuffer: 4 * 1024 * 1024 })
      .catch((error: NodeJS.ErrnoException) => { throw new Error(error.code === "ENOENT" ? "no-ffmpeg" : "no-audio"); });
    const minimum = provider === "fish" ? 10 : 30;
    const seconds = await audioSeconds(sample);
    if (seconds < minimum) {
      const original = await audioSeconds(source);
      logger.warn("Voice sample too short", { owner, provider, sampleSeconds: seconds, sourceSeconds: original, mimeType: asset.mimeType, size: asset.size, parts: asset.parts });
      return await fail(original >= minimum
        ? `The recording is ${Math.round(original)} seconds long, but only ${Math.round(seconds)} seconds of it could be processed. Try saving it as MP3, M4A or WAV and upload it again.`
        : `The recording is too short (${seconds ? `${Math.round(seconds)} seconds` : "its length couldn't be read"}). Record at least ${minimum} seconds of natural speech (a minute is better).`);
    }
    const description = `${platform ? "SpaceMatch Hub read-aloud voice, uploaded by" : "SpaceMatch Hub agent voice for"} ${owner}. Consent recorded by ${rec.consentBy} on ${new Date(rec.consentAt).toISOString()}.`;
    if (provider === "fish") {
      try {
        const voiceId = await createFishVoice(await readFile(sample), rec.name, description);
        if (rec.replacing && rec.replacing !== voiceId) await deleteVoiceAt(rec.replacingProvider, rec.replacing);
        await store({ status: "ready", name: rec.name, provider, voiceId, consentAt: rec.consentAt, consentBy: rec.consentBy, updatedAt: Date.now() }, "worker");
        logger.info("Voice cloned", { owner, provider, voiceId });
      } catch (error) {
        logger.warn("Voice clone failed", { owner, provider, detail: error instanceof VoiceError ? error.detail.slice(0, 300) : String(error) });
        await fail(error instanceof VoiceError ? error.message : "Something went wrong creating the voice. Try again.");
      }
      return;
    }
    const form = new FormData();
    form.append("name", rec.name);
    form.append("description", description);
    form.append("remove_background_noise", "true");
    form.append("files", new Blob([new Uint8Array(await readFile(sample))], { type: "audio/mpeg" }), "sample.mp3");
    const res = await fetch("https://api.elevenlabs.io/v1/voices/add", { method: "POST", headers: { "xi-api-key": apiKey }, body: form });
    const body = await res.text();
    if (!res.ok) {
      logger.warn("Voice clone failed", { owner, status: res.status, body: body.slice(0, 300) });
      return await fail(cloneError(res.status, body));
    }
    const voiceId = (JSON.parse(body) as { voice_id?: string }).voice_id;
    if (!voiceId) return await fail("ElevenLabs didn't return a voice.");
    if (rec.replacing && rec.replacing !== voiceId) await deleteVoiceAt(rec.replacingProvider, rec.replacing);
    await store({ status: "ready", name: rec.name, provider, voiceId, consentAt: rec.consentAt, consentBy: rec.consentBy, updatedAt: Date.now() }, "worker");
    logger.info("Voice cloned", { owner, voiceId });
  } catch (error) {
    const reason = String(error);
    await fail(reason.includes("no-ffmpeg") ? "The reel worker can't process audio right now (ffmpeg is missing). Try again later."
      : reason.includes("no-audio") ? "That file has no usable audio. Upload a recording of you speaking."
      : "Something went wrong creating the voice. Try again.");
    logger.warn("Voice clone error", { owner, error: String(error) });
  } finally {
    await rm(dir, { recursive: true, force: true });
    // Privacy: the raw recording isn't kept once the voice exists (or the attempt failed).
    if (asset) {
      for (let part = 0; part < asset.parts; part++) await deleteObject(`reels/assets/${asset.id}/${part}`).catch(() => {});
      await getOrm().delete(reelAssets).where(eq(reelAssets.id, asset.id)).catch(() => {});
    }
  }
}
