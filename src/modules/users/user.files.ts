// Everything a person put in (or that was made just for them) in the cloud, removed when an admin deletes their
// account: headshots, chat uploads, files Kohda made for them, CMA uploads, Reel Studio uploads (photos, clips, voice
// recordings), their personal name-bar / end-card videos, and their cloned voice at ElevenLabs or Fish.
// Team records stay (listings, CMA reports, finished reels, feedback items with their screenshots), as before.
// Runs before the account row is deleted: if storage can't be cleaned, the deletion stops and can be tried again.
import { eq } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { deleteObject, deletePrefix } from "../../integrations/storage/storage.client.js";
import { logger } from "../../utils/logger.js";

export type FileOwner = { id: string; email: string };

/** Their own storage folders (keyed by user id). Exported for tests. */
export const userFolders = (id: string) => [`headshots/${id}/`, `chat-uploads/${id}/`, `documents/${id}/`, `cma-uploads/${id}/`];

export async function deleteUserFiles(u: FileOwner): Promise<{ files: number; voice: boolean }> {
  if (!/^[\w-]{6,}$/.test(u.id)) throw new Error("Unexpected user id: files not deleted.");
  const email = u.email.toLowerCase();
  let files = 0;

  for (const folder of userFolders(u.id)) files += await deletePrefix(folder);
  // Their CMA headshot (one file). Their profile photo is always under headshots/<id>/ (both upload paths).
  await deleteObject(`cma-headshots/${u.id}`); // no error when there's none

  // Reel Studio uploads (photos, clips, voice recordings): reels/assets/<asset id>/<part>, listed in reel_assets.
  const { reelAssets } = await import("../reel-studio/reel.model.js");
  const assets = await getOrm().select({ id: reelAssets.id }).from(reelAssets).where(eq(reelAssets.owner, email));
  for (const a of assets) files += await deletePrefix(`reels/assets/${a.id}/`);
  if (assets.length) await getOrm().delete(reelAssets).where(eq(reelAssets.owner, email));

  // Their personal name-bar and end-card clips (their name and photo baked in).
  const { personalKey, personalProfile } = await import("../reel-studio/broll-personal.js");
  const profile = await personalProfile(email);
  if (profile) {
    const key = personalKey(profile, "namebar");
    files += await deletePrefix(key.slice(0, key.lastIndexOf("/") + 1));
  }

  // Their cloned voice lives at ElevenLabs or Fish: removed there, then forgotten here.
  const { deleteVoiceAt, getVoice, saveVoice } = await import("../reel-studio/reel-voice.js");
  const voice = await getVoice(email);
  if (voice) {
    if (voice.voiceId) await deleteVoiceAt(voice.provider, voice.voiceId);
    if (voice.replacing) await deleteVoiceAt(voice.replacingProvider, voice.replacing);
    await saveVoice(email, null, "account deleted");
  }

  logger.info("account deleted: files removed", { user: u.id, files, voice: Boolean(voice?.voiceId) });
  return { files, voice: Boolean(voice?.voiceId) };
}
