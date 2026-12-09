// Jarvis by voice: the mic button (ElevenLabs live transcription, same as Voice Fill) and read-aloud
// (ElevenLabs text-to-speech). Both use the Voice Fill ElevenLabs key; the key never reaches the browser.
import { config } from "../../config/index.js";
import { HttpError } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { scribeSessionUrl } from "../voice-fill/voice-fill.service.js";

const MAX_SPOKEN = 2500;

export const voiceReady = () => Boolean(config.voiceFill.elevenLabsKey);

function key(): string {
  const k = config.voiceFill.elevenLabsKey;
  if (!k) throw new HttpError(501, "not_configured", "Voice isn't set up: the ElevenLabs key is missing.");
  return k;
}

/** A single-use WebSocket URL for the mic button. */
export const listenSession = () => scribeSessionUrl(key(), { languageCode: "en", vadSilenceSeconds: 1.2 });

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

/** MP3 of the text in Jarvis's voice. */
export async function speak(text: string): Promise<Buffer> {
  const input = speakable(text);
  if (!input) throw new HttpError(400, "bad_request", "Nothing to read out.");
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(config.assistant.voiceId)}?output_format=mp3_44100_64`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "xi-api-key": key(), "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text: input, model_id: config.assistant.ttsModel }),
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
