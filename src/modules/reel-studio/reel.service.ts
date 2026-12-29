import { personalCid, personalJobKey, personalKey, personalKindOf, personalMeta, personalPosterKey, personalProfile, PERSONAL_KINDS, REEL_BROLL_PERSONAL } from "./broll-personal.js";
import { brollCatalog, brollMedia } from "./broll.service.js";
import { join } from "node:path";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { deleteVoiceAt, getVoice, REEL_CLONE, saveVoice } from "./reel-voice.js";
import { z } from "zod";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { copyObject, objectSize, signedDownloadUrl, signedUploadUrl, stableDownloadUrl } from "../../integrations/storage/storage.client.js";
import { chatUpload, UPLOAD_CHUNK } from "../assistant/assistant.uploads.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { newId, randomString } from "../../utils/id.js";
import { enqueue, enqueueUnique } from "../jobs/job.service.js";
import { users } from "../users/user.model.js";
import { driveClips } from "./reel-drive.js";
import { musicLibrary, NO_EFFECTS } from "./reel-effects.js";
import { acceptEditedEffects, cutJoins, editedEffectsSchema, effectPicksSchema, effectsForEditor } from "./reel-picks.js";
import { type Clip, type Payment, type ReelOrder, type Revision, reelAssets, reelOrders } from "./reel.model.js";
import { can } from "../../shared/permissions.js";

export const REEL_RENDER = "reelStudio.render";
export const REEL_NOTIFY = "reelStudio.notify";
const CHUNK = 16 * 1024 ** 2;
const MAX_CLIP_BYTES = 5 * 1024 ** 3;
const FREE = 5;
// Two packages (keys kept so earlier orders still resolve): a short reel up to 60 s, and a full-length edit
// (seconds: null) that keeps everything meaningful and only cuts what isn't needed.
const tiers: Record<"quick" | "signature", { price: number; maxClips: number; seconds: number | null; revisions: number; name: string }> = {
  quick: { price: 1200, maxClips: 3, seconds: 60, revisions: 1, name: "Short" },
  signature: { price: 2500, maxClips: 10, seconds: null, revisions: 2, name: "Full length" },
};
const formats = ["instagram", "tiktok", "shorts", "fb_reel", "fb_feed", "square", "youtube"];
export const staff = (actor: AuthUser) => can(actor, "reels.manage");
const canTest = (actor: AuthUser) => config.reelStudio.testPayments &&
  (staff(actor) || actor.role === "agent" || actor.role === "broker");
const testOrder = sql`exists (select 1 from jsonb_array_elements(${reelOrders.payments}) p where p->>'test' = 'true')`;
const canConfirm = (actor: AuthUser) => staff(actor) && config.reelStudio.confirmers.includes(actor.email.toLowerCase());
const assetKey = (id: string, part: number) => `reels/assets/${id}/${part}`;
/** Queued again after a failed attempt (the worker writes "Attempt n of 3 didn't finish…"). */
const retrying = (row: Pick<ReelOrder, "status" | "statusNote">) => row.status === "queued" && !!row.statusNote?.startsWith("Attempt ");
const freeRevisions = (row: ReelOrder) => Math.max(0, (tiers[row.tier as keyof typeof tiers]?.revisions ?? 0) - row.revisions.filter(r => !r.paid && r.kind !== "captions").length);
const openPayment = (row: ReelOrder) => row.payments.find(p => p.status !== "confirmed");
const paid = (row: Pick<ReelOrder, "payments">) => row.payments.filter(p => p.status === "confirmed" && !p.test).reduce((sum, p) => sum + p.amount, 0) / 100;

async function account(actor: AuthUser, as?: string) {
  const owner = (as ?? actor.email).toLowerCase();
  if (owner !== actor.email.toLowerCase() && !staff(actor)) throw forbidden("Staff access required.");
  const [user] = await getOrm().select().from(users).where(eq(users.email, owner));
  if (!user || user.status !== "active") throw notFound("Agent not found.");
  return { owner, name: user.name, phone: user.phone, photoKey: user.photoKey, driveFolderId: user.driveFolderId };
}

async function remaining(owner: string, db: Pick<ReturnType<typeof getOrm>, "select"> = getOrm()) {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(reelOrders)
    .where(and(eq(reelOrders.owner, owner), eq(reelOrders.free, 1), sql`${reelOrders.status} <> 'cancelled'`));
  return Math.max(0, FREE - (row?.n ?? 0));
}

export const asQuery = z.object({ as: z.email().optional() });

/**
 * The B-Roll Library for this user (or the agent staff are ordering for). "Your name & end card" is made for each
 * agent from their Hub profile (broll-personal.ts): opening the library queues it on the reel worker when it's missing
 * or the profile changed, and the page polls until it's ready. The old per-agent K03/K04 files are no longer listed.
 */
export async function brollFor(actor: AuthUser, as?: string) {
  const { owner } = await account(actor, as);
  const catalog = await brollCatalog();
  const profile = await personalProfile(owner);
  const personal = profile ? await Promise.all(PERSONAL_KINDS.map(async kind => {
    const size = await objectSize(personalKey(profile, kind));
    return {
      cid: personalCid(kind), cat: "personal", dur: 5, agent: profile.name, isNew: false, available: !!size,
      thumb: size ? await stableDownloadUrl(personalPosterKey(profile, kind), 12 * 3600) : null, ...personalMeta(profile, kind),
    };
  })) : [];
  const making = personal.some(c => !c.available);
  if (profile && making && config.storage.isConfigured) await enqueueUnique(REEL_BROLL_PERSONAL, { email: owner, key: personalJobKey(profile) }, "key");
  return { ...catalog, clips: [...personal, ...catalog.clips.filter(c => !c.agent)], name: profile?.name ?? "", personal: making ? "making" as const : "ready" as const };
}

/** A clip's playable link: library clips, or this agent's own name bar / end card. */
export async function brollPreviewFor(actor: AuthUser, cid: string, as?: string) {
  const { key, size } = await brollFile(cid, (await account(actor, as)).owner);
  return { size, url: await signedDownloadUrl(key) };
}

async function brollFile(cid: string, owner: string) {
  const kind = personalKindOf(cid);
  if (!kind) return brollMedia(cid);
  const profile = await personalProfile(owner);
  const key = profile && personalKey(profile, kind);
  const size = key ? await objectSize(key) : null;
  if (!profile || !key || !size) throw notFound("Your name bar and end card are still being made. Try again in a minute.");
  const meta = personalMeta(profile, kind);
  return { key, size, name: meta.file, mimeType: "video/mp4", green: meta.green };
}
export async function freeInfo(actor: AuthUser, as?: string) {
  return { left: await remaining((await account(actor, as)).owner), total: FREE };
}

export async function configuration(actor: AuthUser) {
  const isStaff = staff(actor);
  const agents = isStaff ? await getOrm().select({ name: users.name, email: users.email }).from(users).where(and(eq(users.status, "active"), inArray(users.role, ["agent", "ops", "admin"]))) : [];
  const [count] = canConfirm(actor) || canTest(actor)
    ? await getOrm().select({ n: sql<number>`count(*)::int` }).from(reelOrders).where(and(
      eq(reelOrders.status, "payment_sent"),
      isStaff ? undefined : eq(reelOrders.owner, actor.email.toLowerCase()),
      sql`exists (select 1 from jsonb_array_elements(${reelOrders.payments}) p where p->>'status' = 'sent'
        and case when p->>'test' = 'true' then ${canTest(actor)}::boolean else ${canConfirm(actor)}::boolean end)`,
    ))
    : [];
  return { isStaff, isAdmin: isStaff, canConfirm: canConfirm(actor), canTestPayments: canTest(actor), toConfirm: count?.n ?? 0, zelleTo: config.reelStudio.recipient ?? "", myCell: (await account(actor)).phone, agents };
}

export const uploadBody = z.object({ name: z.string().trim().min(1).max(180), size: z.number().int().min(1).max(MAX_CLIP_BYTES), mimeType: z.string().regex(/^((video|audio)\/[\w.+-]+|image\/(jpeg|png|webp))$/), as: z.email().optional() });
/** What an upload is used as: video = clips and cutaways, image = photos, audio = voice recordings and music. */
export const assetKindOf = (mimeType: string) => mimeType.startsWith("audio/") ? "audio" : mimeType.startsWith("image/") ? "image" : "video";
export async function beginUpload(actor: AuthUser, input: z.infer<typeof uploadBody>) {
  const { owner } = await account(actor, input.as);
  const id = newId();
  const parts = Math.ceil(input.size / CHUNK);
  const urls = await Promise.all(Array.from({ length: parts }, (_, part) => signedUploadUrl(assetKey(id, part), "application/octet-stream", 3600)));
  await getOrm().insert(reelAssets).values({ id, owner, name: input.name, size: input.size, mimeType: input.mimeType, parts });
  return { id, urls, chunkSize: CHUNK };
}

export async function finishUpload(actor: AuthUser, id: string, as?: string) {
  const { owner } = await account(actor, as);
  const [asset] = await getOrm().select().from(reelAssets).where(and(eq(reelAssets.id, id), eq(reelAssets.owner, owner)));
  if (!asset) throw notFound("Upload not found.");
  if (!asset.ready) {
    for (let start = 0; start < asset.parts; start += 24) {
      const parts = Array.from({ length: Math.min(24, asset.parts - start) }, (_, i) => start + i);
      const sizes = await Promise.all(parts.map(part => objectSize(assetKey(id, part))));
      if (sizes.some((size, i) => size !== Math.min(CHUNK, asset.size - parts[i]! * CHUNK))) {
        throw conflict("Some clip parts are missing. Upload them again.");
      }
    }
    await getOrm().update(reelAssets).set({ ready: 1 }).where(eq(reelAssets.id, id));
  }
  return { id: `hub:${id}`, name: asset.name, link: "hub", size: asset.size, mimeType: asset.mimeType };
}

export async function assetList(actor: AuthUser, as?: string, kinds: ("video" | "image" | "audio")[] = ["video"]) {
  const { owner } = await account(actor, as);
  const assets = await getOrm().select().from(reelAssets).where(and(eq(reelAssets.owner, owner), eq(reelAssets.ready, 1))).orderBy(desc(reelAssets.createdAt)).limit(200);
  // Default: clips only (audio uploads are voice recordings or music; images are photos for cutaways).
  return assets.filter(a => kinds.includes(assetKindOf(a.mimeType))).map(a => ({ id: `hub:${a.id}`, name: a.name, mimeType: a.mimeType, size: a.size, link: "hub" }));
}
/** The licensed music library for the order form (listen links stream through the API). */
export const musicTracks = () => musicLibrary().tracks.map(t => ({ id: t.id, title: t.title ?? t.id, mood: t.mood, url: `/api/v1/reel-studio/music/${t.id}` }));
/** A library track's file on disk, or null. */
export function musicFile(id: string): string | null {
  const library = musicLibrary();
  const track = library.tracks.find(t => t.id === id);
  return track ? join(library.dir, track.file) : null;
}

export async function driveList(actor: AuthUser, as?: string) {
  const { owner, driveFolderId } = await account(actor, as);
  return { email: owner, checkedAt: Date.now(), files: await driveClips(owner, driveFolderId) };
}

/**
 * Files attached in the Kohda chat ("up:<id>") become this owner's Reel Studio files ("hub:<id>"): the parts are
 * copied inside storage (same part size), once: the same upload always maps to the same file.
 */
async function adoptUploads(actor: AuthUser, owner: string, refs: string[]): Promise<Map<string, string>> {
  if (CHUNK !== UPLOAD_CHUNK) throw new Error("Reel and chat upload part sizes differ.");
  const out = new Map<string, string>();
  for (const ref of new Set(refs.filter(r => r.startsWith("up:")))) {
    const up = await chatUpload(actor, ref);
    if (!/^(video|audio|image)\//.test(up.mimeType)) throw badRequest(`"${up.name}" isn't a video, photo or audio file.`);
    const id = `chat-${up.id}`;
    const [existing] = await getOrm().select({ ready: reelAssets.ready }).from(reelAssets).where(and(eq(reelAssets.id, id), eq(reelAssets.owner, owner)));
    if (!existing?.ready) {
      await Promise.all(up.keys.map((key, part) => copyObject(key, assetKey(id, part))));
      await getOrm().insert(reelAssets).values({ id, owner, name: up.name, size: up.size, mimeType: up.mimeType, parts: up.parts, ready: 1 })
        .onConflictDoUpdate({ target: reelAssets.id, set: { ready: 1 } });
    }
    out.set(ref, `hub:${id}`);
  }
  return out;
}

export const placeBody = z.object({
  requestId: z.uuid(),
  testPayment: z.boolean().optional(),
  tier: z.enum(["quick", "signature"]),
  options: z.object({
    purpose: z.string().max(40),
    title: z.string().max(120).optional(),
    address: z.string().max(160).optional(),
    style: z.string().max(40),
    palette: z.string().max(40),
    renderStyle: z.object({
      font: z.enum(["sans", "serif", "condensed", "rounded", "mono", "script"]),
      weight: z.number().int().min(400).max(900),
      upper: z.boolean(),
      caption: z.enum(["pop", "karaoke", "line", "box", "underline", "outline", "typewriter", "stack"]),
      motion: z.enum(["calm", "punchy", "glide", "snap"]),
      bg: z.string().regex(/^#[0-9a-f]{6}$/i),
      accent: z.string().regex(/^#[0-9a-f]{6}$/i),
      text: z.string().regex(/^#[0-9a-f]{6}$/i),
    }),
    logo: z.boolean(),
    headshot: z.boolean(),
    nameBar: z.boolean(),
    endCard: z.boolean(),
    captions: z.boolean(),
    captionSpot: z.enum(["high", "mid", "low"]).optional(),
    pace: z.enum(["calm", "normal", "fast"]),
    music: z.enum(["none", "none_trending"]),
    /** ElevenLabs voice ID: the speech is re-voiced in this voice after the cut. Omitted = original voice. */
    voice: z.union([z.literal("mine"), z.string().regex(/^(fish:[A-Za-z0-9_-]{8,64}|[A-Za-z0-9]{16,32})$/)]).optional(),
    trendSound: z.string().max(120).optional(),
    cta: z.string().max(20),
    ctaText: z.string().max(80).optional(),
    broll: z.array(z.string().max(20)).max(7),
    autoOrder: z.boolean().optional(),
    formats: z.array(z.enum(formats as [string, ...string[]])).min(1).max(7),
    /** Seconds (15–60), or 0 for full length (only with the Full length package). */
    lengthSec: z.number().finite().refine(n => n === 0 || (n >= 15 && n <= 60), "Choose 15–60 seconds or full length"),
    /** Effects the agent picked (placed exactly after the cut; see reel-picks.ts). */
    effectPicks: effectPicksSchema.optional(),
    /** Music under the reel: a library track or the agent's own upload; volume 0.05–1 (ducked under speech). */
    soundtrack: z.discriminatedUnion("source", [
      z.object({ source: z.literal("library"), track: z.string().max(80), volume: z.number().min(0.05).max(1) }),
      z.object({ source: z.literal("upload"), asset: z.string().regex(/^(hub|up):[\w-]+$/), volume: z.number().min(0.05).max(1) }),
    ]).optional(),
    sample: z.object({ storageId: z.string().max(128), fileName: z.string().max(180).optional(), size: z.number().optional(), match: z.array(z.enum(["edit", "story"])).max(2) }).optional(),
  }),
  clips: z.array(z.object({
    id: z.string().regex(/^(hub|drive|up):[\w-]+$/).max(160), role: z.string().max(30).optional(),
    audio: z.enum(["keep", "mute"]).optional(), volume: z.number().min(0).max(2).optional(),
    trim: z.object({ start: z.number().min(0), end: z.number().positive() }).refine(t => t.end - t.start >= 0.5, "A trimmed clip must keep at least half a second").optional(),
  })).min(1).max(10),
  notes: z.string().max(1500).optional(), as: z.email().optional(),
});

function makePayment(kind: Payment["kind"], amount: number, test = false): Payment {
  if (!test && (!config.reelStudio.recipient || !config.reelStudio.confirmers.length)) throw serviceUnavailable("Zelle payment details are not configured.");
  return { kind, amount, code: `${test ? "TEST-RS" : "RS"}-${randomString(12)}`, status: "awaiting", ...(test ? { test } : {}) };
}

export async function place(actor: AuthUser, input: z.infer<typeof placeBody>) {
  if (input.testPayment && !canTest(actor)) throw forbidden("Test payment access required.");
  const { owner, name, phone, photoKey, driveFolderId } = await account(actor, input.as);
  // Files attached in the Kohda chat: copied into this owner's Reel Studio files first.
  const soundRef = input.options.soundtrack?.source === "upload" ? input.options.soundtrack.asset : undefined;
  const adopted = await adoptUploads(actor, owner, [
    ...input.clips.map(c => c.id), ...(soundRef ? [soundRef] : []),
    ...(input.options.effectPicks ?? []).flatMap(p => (p.kind === "media" ? [p.asset] : [])),
  ]);
  if (adopted.size) {
    const swap = (id: string) => adopted.get(id) ?? id;
    input = {
      ...input,
      clips: input.clips.map(c => ({ ...c, id: swap(c.id) })),
      options: {
        ...input.options,
        ...(input.options.soundtrack?.source === "upload" ? { soundtrack: { ...input.options.soundtrack, asset: swap(input.options.soundtrack.asset) } } : {}),
        ...(input.options.effectPicks ? { effectPicks: input.options.effectPicks.map(p => (p.kind === "media" ? { ...p, asset: swap(p.asset) } : p)) } : {}),
      },
    };
  }
  const tier = tiers[input.tier];
  if (input.clips.length > tier.maxClips) throw badRequest(`This package allows up to ${tier.maxClips} clips.`);
  if (input.options.effectPicks?.some(p => p.placement.at === "custom" && [p.placement, ...(p.placement.also ?? [])].some(x => x.clip >= input.clips.length))) {
    throw badRequest("A picked effect points at a clip that isn't in this order.");
  }
  if (!config.storage.isConfigured) throw serviceUnavailable("Reel file storage is not configured.");
  if (!input.testPayment && !config.reelStudio.editingConfigured) {
    throw serviceUnavailable("AI reel editing is not configured. When test payments are enabled, use Profile → Add test request to test the queue and rendering.");
  }
  if (input.options.voice === "mine") {
    const mine = await getVoice(owner);
    if (mine?.status !== "ready" || !mine.voiceId) throw badRequest("Your voice isn't ready yet. Set it up under Settings → My voice, or choose another voice.");
    // Fish Audio voices dub the reel from its words ("fish:<id>"); ElevenLabs voices re-voice the recording.
    input = { ...input, options: { ...input.options, voice: mine.provider === "fish" ? `fish:${mine.voiceId}` : mine.voiceId } };
  }
  const voiceOpt = input.options.voice;
  if (voiceOpt && (voiceOpt.startsWith("fish:") ? !config.reelStudio.fishKey : !config.reelStudio.scribeKey)) throw serviceUnavailable("Voice changing is not configured. Choose the original voice.");
  const sample = input.options.sample;
  if (sample && !sample.storageId) throw badRequest("Upload a reference video to use it with this order.");
  const hubIds = input.clips.filter(c => c.id.startsWith("hub:")).map(c => c.id.slice(4));
  if (sample?.storageId) hubIds.push(sample.storageId.replace(/^hub:/, ""));
  const assets = hubIds.length ? await getOrm().select().from(reelAssets).where(and(eq(reelAssets.owner, owner), eq(reelAssets.ready, 1), inArray(reelAssets.id, hubIds))) : [];
  const driveIds = input.clips.filter(c => c.id.startsWith("drive:")).map(c => c.id.slice(6));
  const drive = driveIds.length ? await driveClips(owner, driveFolderId, [...new Set(driveIds)]) : [];
  const clips: Clip[] = input.clips.map(c => {
    const asset = assets.find(a => `hub:${a.id}` === c.id);
    if (asset) return { ...c, name: asset.name, keys: Array.from({ length: asset.parts }, (_, part) => assetKey(asset.id, part)) };
    const file = drive.find(f => f.id === c.id);
    if (!file) throw badRequest("A selected clip is no longer available.");
    if (file.size > MAX_CLIP_BYTES) throw badRequest("Use clips smaller than 5 GB.");
    return { ...c, name: file.name, driveId: file.id.slice(6) };
  });
  const reference = sample?.storageId ? assets.find(a => a.id === sample.storageId?.replace(/^hub:/, "")) : undefined;
  if (sample?.storageId && !reference) throw badRequest("The reference upload is unavailable.");
  // The agent's music and cutaway photos/clips: must be their own finished uploads of the right kind.
  const soundtrack = input.options.soundtrack;
  if (soundtrack?.source === "library" && !musicLibrary().tracks.some(t => t.id === soundtrack.track)) throw badRequest("That music track is no longer in the library.");
  const wanted = new Map<string, "audio" | "visual">();
  if (soundtrack?.source === "upload") wanted.set(soundtrack.asset, "audio");
  for (const p of input.options.effectPicks ?? []) if (p.kind === "media" && p.asset.startsWith("hub:")) wanted.set(p.asset, "visual");
  const mediaRows = wanted.size ? await getOrm().select().from(reelAssets)
    .where(and(eq(reelAssets.owner, owner), eq(reelAssets.ready, 1), inArray(reelAssets.id, [...wanted.keys()].map(k => k.slice(4))))) : [];
  for (const [assetId, use] of wanted) {
    const row = mediaRows.find(a => `hub:${a.id}` === assetId);
    if (!row) throw badRequest("A photo, clip or music file you picked is no longer available.");
    const kind = assetKindOf(row.mimeType);
    if (use === "audio" ? kind !== "audio" : kind === "audio") throw badRequest(use === "audio" ? "Pick an audio file for the music." : "Pick a photo or video to show on screen.");
  }
  const media: Record<string, { keys: string[]; mimeType: string; name: string; green?: boolean }> = Object.fromEntries(mediaRows.map(a => [`hub:${a.id}`, { keys: Array.from({ length: a.parts }, (_, part) => assetKey(a.id, part)), mimeType: a.mimeType, name: a.name }]));
  const libraryIds = new Set((input.options.effectPicks ?? []).flatMap(p =>
    p.kind === "media" && p.asset.startsWith("broll:") ? [p.asset] : [],
  ));
  for (const id of libraryIds) {
    // "me-namebar" / "me-endcard" always mean the order owner's own, so an agent can't put someone else's in.
    const { key, mimeType, name: fileName, green } = await brollFile(id.slice("broll:".length), owner);
    media[id] = { keys: [key], mimeType, name: fileName, ...(green ? { green: true } : {}) };
  }
  return getOrm().transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${owner}))`);
    const id = input.requestId;
    const [existing] = await tx.select({ owner: reelOrders.owner }).from(reelOrders).where(eq(reelOrders.id, id));
    if (existing?.owner === owner) return id;
    if (existing) throw conflict("The order identifier is already in use.");
    const free = !input.testPayment && (await remaining(owner, tx)) > 0;
    const now = new Date();
    const options = { ...input.options, ...(Object.keys(media).length ? { media } : {}), agentPhone: phone, photoKey, lengthSec: tier.seconds === null ? input.options.lengthSec : Math.min(input.options.lengthSec || tier.seconds, tier.seconds), formats: [...new Set(input.options.formats)],
      sampleKeys: reference ? Array.from({ length: reference.parts }, (_, part) => assetKey(reference.id, part)) : undefined };
    await tx.insert(reelOrders).values({
      id, owner, agentName: name, tier: input.tier, price: free ? 0 : tier.price, free: +free, status: free ? "queued" : "awaiting_payment",
      queuedAt: free ? now : null, generation: free ? 1 : 0, clips, options, notes: input.notes, outputs: [], revisions: [], captionLines: [],
      payments: free ? [] : [makePayment("order", tier.price, input.testPayment)],
    });
    if (free) await enqueue(REEL_RENDER, { id, generation: 1 }, now, tx);
    return id;
  });
}

function paymentView(p: Payment) { return { ...p, amount: p.amount / 100 }; }
function publicOptions(options: ReelOrder["options"]) {
  const { agentPhone: _phone, photoKey: _photo, sampleKeys: _keys, ...publicData } = options;
  return publicData;
}
async function view(row: ReelOrder, includeCosts = false) {
  const payment = openPayment(row);
  const outputs = row.outputs.filter(output => output.version === row.version);
  const previewKey = outputs.find(output => output.previewKey)?.previewKey;
  return {
    _id: row.id, agentName: row.agentName, tierName: tiers[row.tier as keyof typeof tiers]?.name ?? row.tier,
    status: row.status, statusLabel: retrying(row) ? "retrying" : row.status.replaceAll("_", " "), statusNote: row.statusNote ?? undefined,
    createdAt: +row.createdAt, queuedAt: row.queuedAt ? +row.queuedAt : undefined, pickedUpAt: row.pickedUpAt ? +row.pickedUpAt : undefined,
    stage: row.stage ?? undefined, stageAt: +row.updatedAt, free: !!row.free, testOrder: row.payments.some(p => p.test), price: row.price / 100, paid: paid(row),
    notes: row.notes ?? undefined, question: row.question ?? undefined, options: publicOptions(row.options), clips: row.clips.map(({ id, name, role }) => ({ id, name, role })),
    openPayment: payment ? paymentView(payment) : null, payments: row.payments.map(paymentView),
    revisions: row.revisions.map((r, i) => ({ ...r, n: i + 1, at: r.at ?? +row.createdAt })), freeRevisionsLeft: freeRevisions(row), captionLines: row.captionLines, version: row.version, canEditCaptions: !!row.timeline,
    editorEffects: row.timeline ? effectsForEditor(row.effects ?? NO_EFFECTS, row.timeline) : null,
    cutJoins: row.timeline ? cutJoins(row.effects ?? NO_EFFECTS, row.timeline) : [],
    previewUrl: previewKey ? await signedDownloadUrl(previewKey) : undefined,
    outputs: await Promise.all(outputs.map(async o => ({ format: o.format, version: o.version, size: o.size, url: await signedDownloadUrl(o.key) }))),
    queueAhead: null, sampleUrl: null, costUsd: includeCosts ? row.legacyCostCredits * 0.0025 : 0, costCredits: includeCosts ? row.legacyCostCredits : 0, deliveryNote: row.deliveryNote ?? undefined,
  };
}

export async function mine(actor: AuthUser, as?: string) {
  const { owner } = await account(actor, as);
  const rows = await getOrm().select().from(reelOrders).where(eq(reelOrders.owner, owner)).orderBy(desc(reelOrders.createdAt)).limit(50);
  return Promise.all(rows.map(row => view(row)));
}

async function reviewRows(actor: AuthUser) {
  const isStaff = staff(actor);
  if (!isStaff && !canTest(actor)) throw forbidden("Payment review access required.");
  const rows = await getOrm().select({
    id: reelOrders.id, agentName: reelOrders.agentName, tier: reelOrders.tier, statusNote: reelOrders.statusNote,
    title: sql<string | null>`${reelOrders.options}->>'title'`,
    status: reelOrders.status, createdAt: reelOrders.createdAt, free: reelOrders.free,
    version: reelOrders.version, payments: reelOrders.payments, costCredits: reelOrders.legacyCostCredits,
    revisionCount: sql<number>`jsonb_array_length(${reelOrders.revisions})`,
  }).from(reelOrders)
    .where(isStaff ? undefined : and(eq(reelOrders.owner, actor.email.toLowerCase()), testOrder))
    .orderBy(desc(reelOrders.createdAt)).limit(300);
  return { rows, isStaff };
}

type ReviewRow = Awaited<ReturnType<typeof reviewRows>>["rows"][number];
function reviewSummary(row: ReviewRow, isStaff: boolean) {
  const costCredits = isStaff ? row.costCredits : 0;
  return {
    _id: row.id, agentName: row.agentName, tierName: tiers[row.tier as keyof typeof tiers]?.name ?? row.tier,
    createdAt: +row.createdAt, free: !!row.free, testOrder: row.payments.some(payment => payment.test),
    paid: paid(row), costCredits, costUsd: costCredits * 0.0025, revisionCount: row.revisionCount,
  };
}

export async function queue(actor: AuthUser) {
  const { rows, isStaff } = await reviewRows(actor);
  return {
    orders: rows.map(row => ({
      ...reviewSummary(row, isStaff), version: row.version, title: row.title, status: row.status,
      statusLabel: retrying(row) ? "retrying" : row.status.replaceAll("_", " "), statusNote: row.statusNote ?? undefined,
      payments: row.status === "payment_sent" ? row.payments.filter(payment => payment.status === "sent").map(paymentView) : [],
    })),
    isStaff, canConfirm: canConfirm(actor), canTestPayments: canTest(actor),
  };
}

export async function ledger(actor: AuthUser) {
  const { rows, isStaff } = await reviewRows(actor);
  const orders = rows.map(row => reviewSummary(row, isStaff));
  const revenue = orders.reduce((sum, order) => sum + order.paid, 0);
  const cost = orders.reduce((sum, order) => sum + order.costUsd, 0);
  const owedToConfirm = rows.flatMap(row => row.payments)
    .filter(payment => payment.status === "sent" && !payment.test).reduce((sum, payment) => sum + payment.amount / 100, 0);
  return {
    orders: orders.filter(order => order.paid > 0 || order.costCredits > 0 || order.testOrder),
    isStaff,
    totals: { revenue, owedToConfirm, cost },
  };
}

export const actionBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sent") }),
  z.object({ action: z.literal("confirm"), code: z.string(), received: z.boolean() }),
  z.object({ action: z.literal("revision"), note: z.string().trim().min(3).max(1500).optional(), effects: editedEffectsSchema.optional() })
    .refine(r => r.note || r.effects, "Describe the change or edit the effects."),
  z.object({ action: z.literal("captions"), edits: z.array(z.object({ i: z.number().int().nonnegative(), text: z.string().trim().min(1).max(200) })).min(1).max(200) }),
  z.object({ action: z.literal("answer"), text: z.string().trim().min(1).max(1500) }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("done") }),
  z.object({ action: z.literal("retry") }),
]);

/**
 * A revision from the modal: a written note (the AI re-cuts), edited effects (re-rendered on the same cut), or both.
 * Uses one revision either way; beyond the tier's free ones it waits for the $4 payment, keeping the edits.
 */
export function revisionPatch(order: ReelOrder, input: Extract<z.infer<typeof actionBody>, { action: "revision" }>, now: Date): { patch: Partial<ReelOrder>; queue: boolean } {
  const effects = input.effects && order.timeline ? acceptEditedEffects(input.effects, order.effects ?? NO_EFFECTS, order.timeline) : undefined;
  const free = freeRevisions(order) > 0;
  const revision: Revision = { note: input.note ?? "Effect changes", at: +now, paid: !free, ...(input.note ? {} : { kind: "effects" as const }), ...(effects ? { effects } : {}) };
  if (!input.note && !effects) throw badRequest("Describe the change or edit the effects.");
  const patch: Partial<ReelOrder> = { revisions: [...order.revisions, revision] };
  if (!free) {
    patch.payments = [...order.payments, makePayment("revision", 400, order.payments.some(p => p.test))];
    patch.status = "revision_payment";
  }
  return { patch, queue: free };
}

export async function transition(actor: AuthUser, id: string, input: z.infer<typeof actionBody>) {
  return getOrm().transaction(async tx => {
    const [order] = await tx.select().from(reelOrders).where(eq(reelOrders.id, id)).for("update");
    if (!order || (!staff(actor) && order.owner !== actor.email.toLowerCase())) throw notFound("Reel order not found.");
    const now = new Date();
    const patch: Partial<ReelOrder> = { updatedAt: now };
    const payment = openPayment(order);
    const awaiting = order.status === "awaiting_payment" || order.status === "revision_payment";
    const rendered = order.status === "delivered" || order.status === "done";
    const updatePayment = (p: Payment) => { patch.payments = order.payments.map(x => x.code === p.code ? p : x); };
    const queueRender = async () => {
      const generation = order.generation + 1;
      Object.assign(patch, { generation, status: "queued", stage: null, statusNote: null, queuedAt: now, question: null });
      await enqueue(REEL_RENDER, { id, generation }, now, tx);
    };

    switch (input.action) {
      case "sent":
        if (order.status === "payment_sent") return { ok: true };
        if (!awaiting || !payment) throw conflict("This order has no outstanding payment.");
        patch.status = "payment_sent";
        updatePayment({ ...payment, status: "sent", sentAt: +now });
        await enqueue(REEL_NOTIFY, { id, code: payment.code, event: "payment_sent", ...(payment.test ? { testRecipient: actor.email } : {}) }, now, tx);
        break;
      case "confirm":
        const target = order.payments.find(p => p.code === input.code);
        if (!(target?.test ? canTest(actor) : canConfirm(actor))) throw forbidden("Payment confirmation access required.");
        if (input.received && order.payments.some(p => p.code === input.code && p.status === "confirmed")) return { ok: true };
        if (!payment || payment.code !== input.code || order.status !== "payment_sent") throw conflict("This payment is no longer awaiting review.");
        if (input.received) {
          updatePayment({ ...payment, status: "confirmed", confirmedAt: +now, confirmedBy: actor.email });
          await queueRender();
        } else {
          updatePayment({ ...payment, status: "awaiting", sentAt: undefined, note: payment.test ? "Test payment rejected. Mark it sent again to retry." : "Payment not found. Check your bank transfer and try again." });
          patch.status = payment.kind === "order" ? "awaiting_payment" : "revision_payment";
          await enqueue(REEL_NOTIFY, { id, code: payment.code, event: "payment_missing" }, now, tx);
        }
        break;
      case "revision": {
        if (!rendered) throw conflict("Wait for the current reel to finish.");
        const r = revisionPatch(order, input, now);
        Object.assign(patch, r.patch);
        if (r.queue) await queueRender();
        break;
      }
      case "captions":
        if (!rendered || !order.timeline) throw conflict("Caption editing is unavailable for this version.");
        if (input.edits.some(edit => !order.captionLines.some(line => line.i === edit.i))) throw badRequest("Unknown caption line.");
        patch.revisions = [...order.revisions, { note: "Caption corrections", at: +now, paid: false, kind: "captions", edits: input.edits }];
        await queueRender();
        break;
      case "answer":
        if (order.status !== "needs_info") throw conflict("There is no open question.");
        patch.answer = input.text;
        await queueRender();
        break;
      case "retry":
        if ((!staff(actor) && !(canTest(actor) && order.payments.some(p => p.test))) || order.status !== "failed") throw conflict("This order cannot be retried.");
        await queueRender();
        break;
      case "done":
        if (!rendered) throw conflict("This reel has not been delivered.");
        patch.status = "done";
        break;
      case "cancel": {
        // The agent (or staff) can stop an order any time before it's delivered: waiting for payment, queued,
        // being edited, waiting on a question, or failed. A render in progress stops at its next step (the worker
        // only saves while it still owns the order), and the waiting render job is removed.
        if (rendered || order.status === "cancelled") throw conflict("This order can no longer be cancelled.");
        const paidForReal = !order.free && order.payments.some(p => p.status === "confirmed" && !p.test);
        patch.status = "cancelled";
        patch.stage = null;
        patch.statusNote = paidForReal ? "Cancelled after payment. Michael will arrange your refund." : `Cancelled by ${staff(actor) && order.owner !== actor.email.toLowerCase() ? "staff" : "you"}.`;
        await tx.execute(sql`delete from jobs where kind = ${REEL_RENDER} and status = 'queued' and payload->>'id' = ${id}`);
        break;
      }
    }
    await tx.update(reelOrders).set(patch).where(eq(reelOrders.id, id));
    return { ok: true, needsPayment: patch.status === "revision_payment" };
  });
}

// ---------- My voice (cloned agent voice) ----------

export const myVoiceBody = z.object({
  assetId: z.string().regex(/^((hub|up):)?[\w-]{1,64}$/),
  name: z.string().trim().min(2).max(60),
  consent: z.literal(true, { error: "Confirm that this is your own voice and you agree to it being cloned." }),
  as: z.email().optional(),
});

/** What Settings → My voice shows. */
export async function myVoice(actor: AuthUser, as?: string) {
  const { owner } = await account(actor, as);
  const rec = await getVoice(owner);
  const provider = config.reelStudio.cloneProvider;
  return {
    available: !!provider, provider,
    voice: rec ? { status: rec.status, name: rec.name, error: rec.error, updatedAt: rec.updatedAt, ready: rec.status === "ready", provider: rec.provider ?? "elevenlabs" } : null,
  };
}

/** Starts cloning from an uploaded recording (audio or video). The reel worker does the work and deletes the recording. */
export async function startVoiceClone(actor: AuthUser, input: z.infer<typeof myVoiceBody>) {
  const provider = config.reelStudio.cloneProvider;
  if (!provider) throw serviceUnavailable("Voice cloning is not configured.");
  const { owner } = await account(actor, input.as);
  // A recording attached in the Kohda chat is copied into their Reel Studio files first.
  const ref = input.assetId.startsWith("up:") ? (await adoptUploads(actor, owner, [input.assetId])).get(input.assetId)! : input.assetId;
  const assetId = ref.replace(/^hub:/, "");
  const [asset] = await getOrm().select().from(reelAssets).where(and(eq(reelAssets.id, assetId), eq(reelAssets.owner, owner), eq(reelAssets.ready, 1)));
  if (!asset) throw badRequest("Upload your recording first.");
  const prev = await getVoice(owner);
  if (prev?.status === "cloning") throw conflict("Your voice is already being created. Give it a minute.");
  await saveVoice(owner, {
    status: "cloning", name: input.name, provider, consentAt: Date.now(), consentBy: actor.email.toLowerCase(), sampleAssetId: assetId,
    replacing: prev?.voiceId, replacingProvider: prev?.provider, updatedAt: Date.now(),
  }, actor.email);
  await enqueue(REEL_CLONE, { owner, assetId });
  return myVoice(actor, input.as);
}

/** Removes the agent's cloned voice (from ElevenLabs too). Reels already made keep their audio. */
export async function removeVoice(actor: AuthUser, as?: string) {
  const { owner } = await account(actor, as);
  const rec = await getVoice(owner);
  if (rec?.voiceId) await deleteVoiceAt(rec.provider, rec.voiceId);
  if (rec?.replacing) await deleteVoiceAt(rec.replacingProvider, rec.replacing);
  await saveVoice(owner, null, actor.email);
  return { ok: true };
}
