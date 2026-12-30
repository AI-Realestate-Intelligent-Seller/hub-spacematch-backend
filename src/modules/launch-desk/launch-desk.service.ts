// Launch desk (was convex/launchDesk.ts): the agent adds photos, facts and approved copy to a listing; the office
// enters it in MLS and Top Agent Network (TAN) from one sheet. Launch steps check themselves off along the way.
// The listing team edits media, facts and copy. The office (listings.manage) gets the desk, the sheet, MLS and TAN.
import { config } from "../../config/index.js";
import { esc, hubLink, shell } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { deleteObject, objectSize, signedUploadUrl, stableDownloadUrl } from "../../integrations/storage/storage.client.js";
import { chicagoDay } from "../../shared/chicago.js";
import { FACT_FIELDS, LAUNCH_STEPS } from "../../shared/launch-steps.js";
import { can } from "../../shared/permissions.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { countSignins, countSigninsFor } from "../forms/form.repository.js";
import { ordersForListings } from "../ad-orders/ad-order.service.js";
import { enqueue } from "../jobs/job.service.js";
import { findByListing as findPlan } from "../listing-plans/listing-plan.repository.js";
import { adsForListings } from "../listing-ads/listing-ad.service.js";
import type { ListingRow } from "../listings/listing.model.js";
import * as listings from "../listings/listing.service.js";
import { heldListingIds, openHousesForListings } from "../open-houses/open-house.service.js";
import { listEmailsByRoles } from "../users/user.service.js";
import { type MlsFile, readMlsSheet, writeCopy } from "./launch-desk.ai.js";
import * as repo from "./launch-desk.repository.js";
import { dateTicks, deskTasks, MAX_FILE_BYTES, MAX_FILES, MEDIA_TYPES, mediaFolder } from "./launch-desk.rules.js";
import { launchTimeline } from "./launch-status.js";

export const JOB_READY_FOR_MLS = "launch.readyForMls";
const coverUrl = (mediaId: string) => `/api/v1/public/listing-photos/${mediaId}`;

const team = (actor: AuthUser, id: string) => listings.ownedListing(actor, id);

/** The Launch desk part of a listing, as the pages read it. */
const launchOf = (l: ListingRow) => ({
  mlsNumber: l.mlsNumber, mlsStatus: l.mlsStatus, tanAt: l.tanAt, tanBy: l.tanBy, mediaLink: l.mediaLink, facts: l.facts, copy: l.copy, photoUrl: l.photoUrl, steps: l.steps, status: l.status, liveDate: l.liveDate,
});
async function fresh(id: string) {
  const l = await listings.listingById(id);
  if (!l) throw notFound("Listing not found.");
  return launchOf(l);
}

// ---------- Media ----------

async function files(l: ListingRow) {
  const rows = await repo.listMedia(l.id);
  return Promise.all(rows.map(async m => ({
    id: m.id, name: m.name, kind: m.kind, size: m.size, cover: l.photoUrl === coverUrl(m.id), createdAt: m.createdAt,
    url: await stableDownloadUrl(m.key, 7200),
  })));
}

export async function media(actor: AuthUser, id: string) {
  const l = await team(actor, id);
  return { files: await files(l), maxFiles: MAX_FILES, maxBytes: MAX_FILE_BYTES };
}

/** Where the browser uploads one file. Nothing is saved until addMedia. */
export async function startUpload(actor: AuthUser, id: string, contentType: string, size: number) {
  const l = await team(actor, id);
  const type = MEDIA_TYPES[contentType];
  if (!type) throw badRequest("Use JPG, PNG or WebP photos, or MP4 or MOV videos.");
  if (size > MAX_FILE_BYTES) throw badRequest("Each file can be up to 50 MB. For bigger videos, add the photographer's delivery link.");
  if ((await repo.listMedia(l.id)).length >= MAX_FILES) throw badRequest(`Up to ${MAX_FILES} files per listing.`);
  if (!config.storage.isConfigured) throw serviceUnavailable("Uploads aren't set up yet. Ask an admin.");
  const key = `${mediaFolder(l.id)}${newId()}.${type.ext}`;
  return { key, uploadUrl: await signedUploadUrl(key, contentType) };
}

export async function addMedia(actor: AuthUser, id: string, a: { key: string; name: string }) {
  const l = await team(actor, id);
  const [, file, ext] = a.key.match(/^listing-media\/\w+\/(\w{10,40})\.(\w{3,4})$/) ?? [];
  const contentType = Object.keys(MEDIA_TYPES).find(t => MEDIA_TYPES[t]!.ext === ext);
  if (!file || !contentType || !a.key.startsWith(mediaFolder(l.id))) throw badRequest("That upload isn't for this listing.");
  const size = await objectSize(a.key);
  if (!size) throw badRequest("The file didn't finish uploading. Try it again.");
  const tooMany = (await repo.listMedia(l.id)).length >= MAX_FILES;
  if (size > MAX_FILE_BYTES || tooMany) {
    await deleteObject(a.key).catch(() => {});
    throw badRequest(tooMany ? `Up to ${MAX_FILES} files per listing.` : "Each file can be up to 50 MB.");
  }
  const { kind } = MEDIA_TYPES[contentType]!;
  const added = await repo.addMedia({ id: file, listingId: l.id, key: a.key, name: a.name, kind, size, contentType, byEmail: actor.email });
  if (added && kind === "photo") {
    // The first photo becomes the cover when none is set.
    await listings.changeLaunch(l.id, x => (x.photoUrl ? undefined : { photoUrl: coverUrl(file) }), actor.email);
    await listings.tickLaunchStep(l.id, "media", "Photos are in", { byEmail: actor.email });
    await tellOffice(l.id);
  }
  return { id: file };
}

async function mediaOf(listingId: string, mediaId: string) {
  const m = await repo.findMedia(mediaId);
  if (!m || m.listingId !== listingId) throw notFound("File not found.");
  return m;
}

export async function setCover(actor: AuthUser, id: string, mediaId: string) {
  const l = await team(actor, id);
  if ((await mediaOf(l.id, mediaId)).kind !== "photo") throw badRequest("Pick a photo.");
  await listings.changeLaunch(l.id, () => ({ photoUrl: coverUrl(mediaId) }), actor.email);
  return { ok: true };
}

export async function removeMedia(actor: AuthUser, id: string, mediaId: string) {
  const l = await team(actor, id);
  const m = await mediaOf(l.id, mediaId);
  await repo.deleteMedia(m.id);
  const next = (await repo.listMedia(l.id)).find(x => x.kind === "photo");
  await listings.changeLaunch(l.id, x => (x.photoUrl === coverUrl(m.id) ? { photoUrl: next ? coverUrl(next.id) : null } : undefined), actor.email);
  await deleteObject(m.key).catch(e => logger.warn("launch desk: file not deleted", { mediaId, error: String(e).slice(0, 200) }));
  return { ok: true };
}

/** A cover photo for the seller page and listing cards (no sign-in). Only a listing's current cover is served. */
export async function publicCover(mediaId: string): Promise<string> {
  const m = await repo.findMedia(mediaId);
  const l = m && (await listings.listingById(m.listingId));
  if (!m || l?.photoUrl !== coverUrl(m.id)) throw notFound("Photo not found.");
  return stableDownloadUrl(m.key, 7200);
}

export async function setMediaLink(actor: AuthUser, id: string, url: string | null) {
  const l = await team(actor, id);
  await listings.changeLaunch(l.id, () => ({ mediaLink: url }), actor.email);
  return fresh(l.id);
}

// ---------- Facts and copy ----------

export async function saveFacts(actor: AuthUser, id: string, facts: Record<string, string>) {
  const l = await team(actor, id);
  const clean = Object.fromEntries(FACT_FIELDS.map(f => [f.key, facts[f.key]?.trim().slice(0, 400)]).filter(([, v]) => v)) as Record<string, string>;
  await listings.changeLaunch(l.id, () => ({ facts: clean }), actor.email);
  return fresh(l.id);
}

/** Saves the words. Changing any of them after approval means approving again. */
export async function saveCopy(actor: AuthUser, id: string, a: { remarks?: string; tan?: string; caption?: string }) {
  const l = await team(actor, id);
  await listings.changeLaunch(l.id, x => {
    const next = { ...x.copy };
    for (const k of ["remarks", "tan", "caption"] as const) {
      if (a[k] === undefined || a[k] === (x.copy[k] ?? "")) continue;
      if (a[k]) next[k] = a[k];
      else delete next[k];
      delete next.approvedAt;
      delete next.approvedBy;
    }
    return { copy: next };
  }, actor.email);
  return fresh(l.id);
}

export async function approveCopy(actor: AuthUser, id: string) {
  const l = await team(actor, id);
  const r = await listings.changeLaunch(l.id, x => (x.copy.remarks ? { copy: { ...x.copy, approvedAt: new Date().toISOString(), approvedBy: actor.name } } : undefined), actor.email);
  if (!r) throw badRequest("Write or draft the MLS remarks first.");
  await listings.tickLaunchStep(l.id, "copy", `Approved by ${actor.name}`, { byEmail: actor.email });
  await tellOffice(l.id);
  return fresh(l.id);
}

const noGuests = (actor: AuthUser) => {
  if (actor.role === "guest") throw forbidden("Only SpaceMatch team members can use this.");
};

/** Writes a first version from the saved facts. It replaces the current words, so it needs approving again. */
export async function draftCopy(actor: AuthUser, id: string) {
  noGuests(actor);
  const l = await team(actor, id);
  const plan = await findPlan(l.id);
  const c = await writeCopy({
    address: l.address, price: listings.formatCents(l.priceCents) ?? null, status: l.status, facts: l.facts,
    plan: plan?.status === "ready" ? JSON.stringify(plan.plan ?? {}).slice(0, 7000) : null,
  });
  await listings.changeLaunch(l.id, () => ({ copy: { remarks: c.remarks.trim().slice(0, 4000), tan: c.tan.trim().slice(0, 2000), caption: c.caption.trim().slice(0, 2200), draftedAt: new Date().toISOString() } }), actor.email);
  return fresh(l.id);
}

/** Facts from pasted MLS text, its PDF or screenshots. Nothing is saved: the agent checks the form first. */
export async function readMls(actor: AuthUser, id: string, text: string, attached: MlsFile[]) {
  noGuests(actor);
  await team(actor, id);
  if (text.length < 40 && !attached.length) throw badRequest("Paste the MLS listing text, or add its PDF or a screenshot.");
  return readMlsSheet(text, attached);
}

// ---------- MLS and Top Agent Network (listing team or office) ----------

export async function setMls(actor: AuthUser, id: string, a: { mlsNumber: string | null; mlsStatus: "Private" | "Active" | null }) {
  const { listing: l } = await listings.launchListing(actor, id);
  await listings.changeLaunch(l.id, () => ({ mlsNumber: a.mlsNumber, mlsStatus: a.mlsNumber ? a.mlsStatus : null }), actor.email);
  if (a.mlsNumber && a.mlsStatus === "Active") await listings.tickLaunchStep(l.id, "mls", `MLS #${a.mlsNumber} is Active`, { byEmail: actor.email });
  return fresh(l.id);
}

export async function setTan(actor: AuthUser, id: string, done: boolean) {
  const { listing: l } = await listings.launchListing(actor, id);
  await listings.changeLaunch(l.id, () => (done ? { tanAt: new Date(), tanBy: actor.name } : { tanAt: null, tanBy: null }), actor.email);
  if (done) await listings.tickLaunchStep(l.id, "broadcast", "On Top Agent Network as Coming Soon", { byEmail: actor.email });
  return fresh(l.id);
}

/** Everything the office types into MLS, on one page. */
export async function sheet(actor: AuthUser, id: string) {
  const { listing: l, onTeam } = await listings.launchListing(actor, id);
  return {
    onTeam,
    listing: {
      id: l.id, address: l.address, price: listings.formatCents(l.priceCents) ?? null, sellerName: l.sellerName, agentName: l.agentName, agentEmail: l.agentEmail, coAgents: l.coAgents ?? [],
      links: { website: l.links.website, reel: l.links.reel, youtube: l.links.youtube }, ...launchOf(l),
    },
    files: await files(l),
  };
}

export async function desk() {
  const open = await listings.openListings();
  const counts = await repo.mediaCounts(open.map(l => l.id));
  const today = chicagoDay();
  const rows = open.map(l => {
    const c = counts.get(l.id) ?? { photos: 0, videos: 0 };
    return {
      id: l.id, address: l.address, status: l.status, agentName: l.agentName, coAgentNames: (l.coAgents ?? []).map(x => x.name), photoUrl: l.photoUrl, sellerName: l.sellerName,
      mlsNumber: l.mlsNumber, mlsStatus: l.mlsStatus, liveDate: l.liveDate, tanAt: l.tanAt, ...c, copyApproved: !!l.copy.approvedAt,
      stepsDone: l.steps.filter(s => s.done).length, stepsTotal: LAUNCH_STEPS.length, tasks: deskTasks(l, c.photos, today),
    };
  });
  const ready = (r: (typeof rows)[number]) => Number(r.tasks.some(t => t.ready));
  return { rows: rows.sort((a, b) => ready(b) - ready(a)) }; // newest first within each group
}

const RECENT_MS = 120 * 86_400_000;

/**
 * Launch status: each launch as a timeline. An agent sees the listings they are on; the office sees every launch.
 * Without an id: homes not live yet, and live ones changed in the last 120 days.
 */
export async function status(actor: AuthUser, listingId?: string) {
  const office = can(actor, "listings.manage");
  const rows = listingId
    ? [(await listings.launchListing(actor, listingId)).listing]
    : (await (office ? listings.openListings() : listings.teamListings(actor)))
        .filter(l => l.status === "Preparing" || l.status === "Coming soon" || ((l.status === "Active" || l.status === "Under contract") && l.updatedAt.getTime() > Date.now() - RECENT_MS))
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
        .slice(0, 40);
  const ids = rows.map(l => l.id);
  const [counts, ads, orders, houses, signins] = await Promise.all([repo.mediaCounts(ids), adsForListings(ids), ordersForListings(ids), openHousesForListings(ids), countSigninsFor(ids)]);
  const today = chicagoDay();
  return {
    office,
    listings: rows.map(l => {
      const of = <T extends { listingId: string | null }>(list: T[]) => list.filter(x => x.listingId === l.id);
      return {
        id: l.id, address: l.address, status: l.status, agentName: l.agentName, photoUrl: l.photoUrl, onTeam: listings.onListingTeam(l, actor.email),
        steps: launchTimeline({ listing: l, ...(counts.get(l.id) ?? { photos: 0, videos: 0 }), ads: of(ads), orders: of(orders), openHouses: of(houses), signins: signins.get(l.id) ?? 0, today }),
      };
    }),
  };
}

// ---------- Office email and the daily ticks ----------

/** Emails the office once, when the photos are in and the copy is approved but there is no MLS # yet. */
async function tellOffice(id: string) {
  if (!(await repo.countPhotos(id))) return;
  const claimed = await listings.changeLaunch(id, l => (l.copy.approvedAt && !l.mlsNumber && !l.officeNotifiedAt ? { officeNotifiedAt: new Date() } : undefined));
  if (claimed) await enqueue(JOB_READY_FOR_MLS, { listingId: id });
}

export async function mailReadyForMls(listingId: string) {
  const l = await listings.listingById(listingId);
  if (!l || l.mlsNumber) return;
  const photos = await repo.countPhotos(l.id);
  const ops = await listEmailsByRoles(["ops"]);
  const to = ops.length ? ops : await listEmailsByRoles(["admin"]);
  const street = l.address.split(",")[0]!;
  const title = `Ready for MLS: ${street}`;
  const price = listings.formatCents(l.priceCents);
  const first = `${l.agentName} approved the copy for ${l.address}${price ? ` (${price})` : ""}. ${photos} photo${photos === 1 ? " is" : "s are"} uploaded.`;
  const second = `Please enter it in connectMLS (Private unless the agent says Active${l.liveDate ? `, live date ${l.liveDate}` : ""}) and add it to Top Agent Network as Coming Soon. The sheet has every field with copy buttons and the photo download. Type the MLS # on the sheet when you're done.`;
  const href = hubLink(`/listings/${l.id}/sheet`);
  for (const email of to) {
    await sendMail({
      to: email, subject: title, tag: "listing:ready-for-mls",
      html: shell(title, [first, second].map(p => `<p style="font-size:15px;line-height:1.5;color:#333">${esc(p)}</p>`).join(""), { href, label: "Open the MLS sheet" }),
      text: `${title}\n\n${first}\n\n${second}\n\nOpen the MLS sheet: ${href}`,
    });
  }
}

/** Daily: Day 7, Day 14 and Open house steps check themselves off. */
export async function dailyTicks() {
  const today = chicagoDay();
  const held = new Set(await heldListingIds(today));
  let ticked = 0;
  for (const l of await listings.openListings()) {
    const done = new Set(l.steps.filter(s => s.done || s.byHand).map(s => s.key));
    const openHouse = !done.has("openHouse") && (held.has(l.id) || (await countSignins(l.id)) > 0);
    for (const t of dateTicks(l, today, openHouse)) {
      if (!done.has(t.key) && (await listings.tickLaunchStep(l.id, t.key, t.note, { daily: true }))) ticked++;
    }
  }
  return { ticked };
}
