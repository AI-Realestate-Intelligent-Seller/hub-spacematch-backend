// Seller Launch Portal business rules (was convex/listings.ts + convex/suggestions.ts).
// Only members of the listing team can access private listing records.
// Sellers read a private /s/:token page with no login (see the portal functions at the bottom).
import { openReportStatuses } from "../cma-builder/cma-builder.repository.js";
import { formatFreeAddress, isUsState } from "../../shared/address.js";
import { diffListing, recordListingChanges } from "../morning-report/morning-report.changes.js";
import { homesProperty } from "../../shared/homes-parse.js";
import { addressKey, LAUNCH_STEPS, weekOf } from "../../shared/launch-steps.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound } from "../../utils/http-error.js";
import { randomString } from "../../utils/id.js";
import { publishedSummary } from "../cma-builder/cma-builder.public.js";
import { countSignins, listSignins } from "../forms/form.repository.js";
import { wakeWorker } from "../cma-builder/worker-wake.js";
import { enqueue, enqueueMany, enqueueUnique } from "../jobs/job.service.js";
import * as users from "../users/user.service.js";
import { publicAds, runningCounts } from "../listing-ads/listing-ad.service.js";
import { onListingDeleted, onListingStatus } from "../listing-social/listing-social.service.js";
import { type DigestRow, mailAddedToListing, mailFeedbackToReview, mailMondayReminders, mailPlanApproved, mailSellerWeekly, mailTuesdayNudge } from "./listing.mail.js";
import type { LaunchStepState, ListingEventRow, ListingLinks, ListingMetricRow, ListingRow, ListingSuggestionRow } from "./listing.model.js";
import { syncListingSeller } from "./listing.lofty.js";
import { JOB_ZILLOW_CHECK, JOB_ZILLOW_CONNECT, pasteZillow, setZillowConnect } from "./listing.zillow.js";
import { homesTag } from "./listing.homes-mail.js";
import { forwardingCode, zillowReportsFor } from "./listing.zillow-mail.js";
import * as repo from "./listing.repository.js";
import { computeRules, daysOn, type RuleInput } from "./listing.rules.js";
import type {
  AddEventInput,
  CreateListingInput,
  ParsedShowingInput,
  SaveMetricsInput,
  UpdateListingInput,
  UpdateSuggestionInput,
} from "./listing.validation.js";
import { can } from "../../shared/permissions.js";
import { chicagoDay } from "../../shared/chicago.js";
import { config } from "../../config/index.js";
import { deletePrefix } from "../../integrations/storage/storage.client.js";
import { logger } from "../../utils/logger.js";

// ---------- Helpers ----------

const isStaff = (u: AuthUser) => can(u, "listings.manage");
const me = (u: AuthUser) => ({ email: u.email, staff: isStaff(u) });
const newToken = () => randomString(24);

export const CO_AGENT_MAX = 6;
/** The listing agent or a co-listing agent. */
export const onListingTeam = (l: Pick<ListingRow, "agentEmail" | "coAgents">, email: string) => {
  const e = email.toLowerCase();
  return l.agentEmail === e || (l.coAgents ?? []).some(c => c.email === e);
};

/** "$549,000" from cents (display only; the number is stored in cents). */
export const formatCents = (cents: number | null | undefined) =>
  cents == null ? undefined : `$${Math.round(cents / 100).toLocaleString("en-US")}`;

/** Loads a listing the user may manage: their listing team. */
/** The listing, if this user may see it (their listing team); otherwise "not found". */
export async function ownedListing(actor: AuthUser, id: string): Promise<ListingRow> {
  return mine(actor, id);
}

async function mine(actor: AuthUser, id: string): Promise<ListingRow> {
  const l = await repo.findListingById(id);
  if (!l || !onListingTeam(l, actor.email)) throw notFound("Listing not found.");
  return l;
}

async function visible(actor: AuthUser, id: string) {
  return { l: await mine(actor, id), viewOnly: false };
}

/** Everything an agent sees about a listing. */
function toListing(l: ListingRow) {
  return {
    id: l.id,
    address: l.address,
    mlsNumber: l.mlsNumber,
    priceCents: l.priceCents,
    price: formatCents(l.priceCents) ?? null,
    status: l.status,
    photoUrl: l.photoUrl,
    agentUserId: l.agentUserId,
    agentEmail: l.agentEmail,
    agentName: l.agentName,
    coAgents: l.coAgents ?? [],
    sellerName: l.sellerName,
    sellerEmail: l.sellerEmail,
    sellerPhone: l.sellerPhone,
    token: l.token,
    steps: l.steps,
    links: l.links,
    liveDate: l.liveDate,
    zillowPage: l.zillowPage,
    homesPage: l.homesPage,
    loftyLeadId: l.loftyLeadId,
    loftyError: l.loftyError,
    loftyAt: l.loftyAt,
    reelAuto: l.reelAuto,
    ytAuto: l.ytAuto,
    weeklyEmail: l.weeklyEmail,
    mlsStatus: l.mlsStatus,
    tanAt: l.tanAt,
    tanBy: l.tanBy,
    mediaLink: l.mediaLink,
    facts: l.facts,
    copy: l.copy,
    sellerLastSeenAt: l.sellerLastSeenAt,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
  };
}

const metricNumbers = (m: ListingMetricRow) => ({
  zillowViews: m.zillowViews,
  zillowSaves: m.zillowSaves,
  mlsSaved: m.mlsSaved,
  mlsMaybe: m.mlsMaybe,
  mlsNotInterested: m.mlsNotInterested,
  adViews: m.adViews,
  adClicks: m.adClicks,
  reelViews: m.reelViews,
  tiktokViews: m.tiktokViews,
  fbViews: m.fbViews,
  youtubeViews: m.youtubeViews,
  homesViews: m.homesViews,
  homesFavorites: m.homesFavorites,
});

const showingCount = (ev: Pick<ListingEventRow, "kind">[]) =>
  ev.filter(e => e.kind === "showing").length - ev.filter(e => e.kind === "cancelled").length;

/**
 * Background work Convex scheduled with ctx.scheduler. "paidAds.refresh" (on create, address or status
 * change) and "listingAds.refreshWeb" (on website/MLS/address change) are left out: Not queued until the Meta/Google Ads and Google Analytics connectors exist (nothing could run them; restore with the connector).
 */
const followUps = {
  created: (l: ListingRow, byEmail: string) => [
    { kind: "zillow.rollupListing", payload: { listingId: l.id } },
    { kind: "reels.refresh", payload: { listingId: l.id } },
    { kind: "youtube.refresh", payload: { listingId: l.id } },
    ...(l.sellerEmail || l.sellerPhone ? [{ kind: "lofty.syncListingSeller", payload: { listingId: l.id } }] : []),
    { kind: "listingPlans.autoQueue", payload: { listingId: l.id, email: byEmail } },
  ],
};

/** The agent's listing at this address, or a new "Preparing" one for an older CMA request moved to the CMA
 *  Builder (cma.dispatch.ts). No follow-up jobs (Zillow, reels, plans): it exists to hold the CMA until the
 *  agent works on it as a listing. */
export async function cmaListingFor(agent: { id: string; email: string; name: string }, address: string, sellerName: string): Promise<{ id: string; created: boolean }> {
  const key = addressKey(address);
  const mine = (await repo.listListings({ agentEmail: agent.email.toLowerCase() })).find(l => l.addressKey === key);
  if (mine) return { id: mine.id, created: false };
  const l = await repo.insertListing({
    address: formatFreeAddress(address),
    addressKey: key,
    mlsNumber: null,
    priceCents: null,
    status: "Preparing",
    agentUserId: agent.id,
    agentEmail: agent.email.toLowerCase(),
    agentName: agent.name || agent.email,
    coAgents: [],
    sellerName: sellerName.slice(0, 120) || "Owner",
    sellerEmail: null,
    sellerPhone: null,
    token: newToken(),
    steps: LAUNCH_STEPS.map(s => ({ key: s.key, done: false })),
    links: {},
    weeklyEmail: false,
  });
  return { id: l.id, created: true };
}

// ---------- Agent side: listings ----------

export async function listListings(actor: AuthUser, _scope: "mine" | "all" | "team") {
  const rows = await repo.listListings({ agentEmail: actor.email.toLowerCase() });
  const ids = rows.map(r => r.id);
  const [events, week, running] = await Promise.all([repo.eventSummaries(ids), repo.metricsForWeek(ids, weekOf(Date.now())), runningCounts(ids)]);
  const items = rows.map(l => {
    const ev = events.filter(e => e.listingId === l.id);
    const wk = week.find(m => m.listingId === l.id);
    return {
      id: l.id,
      address: formatFreeAddress(l.address),
      status: l.status,
      agentName: l.agentName,
      coAgentNames: (l.coAgents ?? []).map(c => c.name),
      sellerName: l.sellerName,
      photoUrl: l.photoUrl,
      price: formatCents(l.priceCents) ?? null,
      mlsNumber: l.mlsNumber ?? null, // the Listings search finds a listing by MLS #
      stepsDone: l.steps.filter(s => s.done).length,
      stepsTotal: l.steps.length,
      pending: ev.filter(e => e.status === "pending").length,
      showings: showingCount(ev),
      numbersThisWeek: !!wk && wk.enteredByEmail !== "auto",
      adsRunning: running.get(l.id) ?? 0,
      // Saved social video links ("Instagram Reel" in Details is links.reel); only the ones that are set.
      videos: Object.fromEntries(([["instagram", l.links.reel], ["youtube", l.links.youtube], ["tiktok", l.links.tiktok], ["facebook", l.links.facebook]] as const).filter(([, url]) => url)),
      sellerLastSeenAt: l.sellerLastSeenAt,
      updatedAt: l.updatedAt,
    };
  });
  return { items, me: me(actor) };
}

export async function getListing(actor: AuthUser, id: string, section?: "summary" | "numbers" | "activity") {
  const { l, viewOnly } = await visible(actor, id);
  const activity = !section || section === "activity";
  const [events, metrics, oh, pending] = await Promise.all([
    activity ? repo.listEvents(id) : [],
    !section || section === "numbers" ? repo.listMetrics(id) : [],
    activity ? listSignins(id) : [],
    activity ? undefined : repo.countPendingEvents(id),
  ]);
  return {
    listing: toListing(l),
    events,
    metrics,
    pending: pending ?? events.filter(event => event.status === "pending").length,
    openHouse: oh.map(row => ({ _id: row.id, name: row.name, at: row.at.getTime(), status: row.status })),
    thisWeek: weekOf(Date.now()),
    me: me(actor),
    viewOnly,
  };
}

export async function deckContext(actor: AuthUser, id: string) {
  const listing = await mine(actor, id);
  const agent = await users.findReportAgentProfile(listing.agentEmail);
  return {
    sellerName: listing.sellerName,
    address: listing.address,
    agent: {
      email: listing.agentEmail,
      name: agent?.name ?? listing.agentName,
      phone: agent?.phone ?? "",
      title: agent?.title ?? "",
    },
  };
}

/** Who a new listing can be assigned to (the "Listing agent" dropdown, admins/ops only). */
export async function listAgents() {
  return users.listAssignableAgents();
}

export async function createListing(actor: AuthUser, input: CreateListingInput) {
  let agent = { id: actor.id as string | null, email: actor.email.toLowerCase(), name: actor.name || actor.email };
  if (input.agentUserId && input.agentUserId !== actor.id) {
    if (!isStaff(actor)) throw forbidden("Only admins or ops can create a listing for another agent.");
    const u = await users.findActiveUser(input.agentUserId);
    if (!u) throw badRequest("Pick the listing agent.");
    agent = { id: u.id, email: u.email.toLowerCase(), name: u.name };
  }
  const coAgents = await resolveCoAgents(input.coAgentEmails, agent.email);
  const l = await repo.insertListing({
    address: formatFreeAddress(input.address),
    addressKey: addressKey(input.address),
    mlsNumber: input.mlsNumber ?? null,
    priceCents: input.priceCents ?? null,
    status: "Preparing",
    agentUserId: agent.id,
    agentEmail: agent.email,
    agentName: agent.name,
    coAgents,
    sellerName: input.sellerName,
    sellerEmail: input.sellerEmail ?? null,
    sellerPhone: input.sellerPhone ?? null,
    token: newToken(),
    steps: LAUNCH_STEPS.map(s => ({ key: s.key, done: false })),
    links: {},
    weeklyEmail: false,
  });
  await enqueueMany(followUps.created(l, actor.email));
  await mailNewCoAgents(l, coAgents, actor);
  return toListing(l);
}

// ---------- Listing team (co-listing agents) ----------

/** Active Hub people → [{email,name}] co-agents, minus the listing agent and duplicates (max 6). */
async function resolveCoAgents(emails: string[] | undefined, primaryEmail: string) {
  const out: { email: string; name: string }[] = [];
  const wanted = [...new Set((emails ?? []).map(e => e.trim().toLowerCase()).filter(e => e && e !== primaryEmail))];
  if (wanted.length > CO_AGENT_MAX) throw badRequest(`Up to ${CO_AGENT_MAX} co-listing agents.`);
  if (!wanted.length) return out;
  const people = await users.listAssignableAgents();
  for (const e of wanted) {
    const u = people.find(p => p.email.toLowerCase() === e);
    if (!u) throw badRequest(`${e} isn't an active Hub agent.`);
    out.push({ email: e, name: u.name });
  }
  return out;
}

async function mailNewCoAgents(l: ListingRow, added: { email: string; name: string }[], actor: AuthUser) {
  for (const c of added) {
    if (c.email === actor.email.toLowerCase()) continue;
    await mailAddedToListing({ id: l.id, address: formatFreeAddress(l.address) }, c.email, actor.name || actor.email).catch(err =>
      console.error("[listings] co-agent mail failed:", err instanceof Error ? err.message : err));
  }
}

/** Who can be put on a listing team (any signed-in agent picks from this). */
export async function teamChoices() {
  return (await users.listAssignableAgents()).map(a => ({ id: a.id, name: a.name, email: a.email.toLowerCase() }));
}

/**
 * Change the listing team: staff can change the listing agent; staff or the listing agent set co-agents.
 * Newly added co-agents get an email.
 */
export async function setTeam(actor: AuthUser, id: string, a: { agentUserId?: string | null; coAgentEmails: string[] }) {
  const l = await mine(actor, id);
  const staff = isStaff(actor);
  if (!staff && l.agentEmail !== actor.email.toLowerCase()) throw forbidden("Only the listing agent or the office can change the listing team.");
  let primary = { id: l.agentUserId, email: l.agentEmail, name: l.agentName };
  if (a.agentUserId && a.agentUserId !== l.agentUserId) {
    if (!staff) throw forbidden("Only admins or ops can change the listing agent.");
    const u = await users.findActiveUser(a.agentUserId);
    if (!u) throw badRequest("Pick the listing agent.");
    primary = { id: u.id, email: u.email.toLowerCase(), name: u.name };
  }
  const before = new Set((l.coAgents ?? []).map(c => c.email));
  const coAgents = await resolveCoAgents(a.coAgentEmails, primary.email);
  const row = await repo.updateListing(id, { agentUserId: primary.id, agentEmail: primary.email, agentName: primary.name, coAgents });
  // A listing agent who was replaced (staff only) drops off unless kept as a co-agent; a new listing agent gets the same email.
  const added = coAgents.filter(c => !before.has(c.email));
  if (primary.email !== l.agentEmail && primary.email !== actor.email.toLowerCase()) added.push({ email: primary.email, name: primary.name });
  await mailNewCoAgents(row!, added, actor);
  return toListing(row!);
}

export async function updateListing(actor: AuthUser, id: string, a: UpdateListingInput) {
  const l = await mine(actor, id);
  const p: Parameters<typeof repo.updateListing>[1] = {};

  if (a.address !== undefined) {
    p.address = formatFreeAddress(a.address);
    p.addressKey = addressKey(a.address);
  }
  if (a.mlsNumber !== undefined) p.mlsNumber = a.mlsNumber;
  if (a.mlsNumber !== undefined && a.mlsNumber !== l.mlsNumber) p.mlsStatus = null; // a different MLS entry: its status isn't known yet
  if (a.priceCents !== undefined) {
    if (a.priceCents !== null && l.priceCents !== null && a.priceCents !== l.priceCents) {
      await repo.insertEvent({ listingId: id, kind: "price", status: "published", title: `Price updated to ${formatCents(a.priceCents)}`, source: "agent" });
    }
    p.priceCents = a.priceCents;
  }
  if (a.status !== undefined) p.status = a.status;
  if (a.photoUrl !== undefined) p.photoUrl = a.photoUrl;
  if (a.sellerName !== undefined) p.sellerName = a.sellerName;
  if (a.sellerEmail !== undefined) p.sellerEmail = a.sellerEmail;
  if (a.sellerPhone !== undefined) p.sellerPhone = a.sellerPhone;
  if (a.liveDate !== undefined) p.liveDate = a.liveDate;
  if (a.weeklyEmail !== undefined) {
    const sellerEmail = p.sellerEmail !== undefined ? p.sellerEmail : l.sellerEmail;
    if (a.weeklyEmail && !sellerEmail) throw badRequest("Add the seller's email first.");
    p.weeklyEmail = a.weeklyEmail;
  }
  // Clearing the seller email also turns the weekly email off.
  if (p.sellerEmail === null && (p.weeklyEmail ?? l.weeklyEmail)) p.weeklyEmail = false;
  if (a.links) {
    const links: ListingLinks = { ...l.links };
    for (const [k, v] of Object.entries(a.links) as [keyof ListingLinks, string | null | undefined][]) {
      if (v === undefined) continue;
      if (v === null) delete links[k];
      else links[k] = v;
    }
    p.links = links;
    // Another home's link (or none): the old Homes.com tags don't belong to it.
    if (links.homes !== l.links.homes && l.homesPage?.propertyId && homesProperty(links.homes ?? "")?.id !== l.homesPage.propertyId) p.homesPage = null;
  }

  // Seller email/phone changed → a different person: drop the old Lofty link and look up again.
  const contactChanged =
    (p.sellerEmail !== undefined && p.sellerEmail !== l.sellerEmail) || (p.sellerPhone !== undefined && p.sellerPhone !== l.sellerPhone);
  if (contactChanged && l.loftyLeadId) {
    p.loftyLeadId = null;
    p.loftyError = null;
  }
  const linkCleared = (k: "reel" | "youtube") => p.links && !p.links[k] && l.links[k];
  if (linkCleared("reel") && l.reelAuto) p.reelAuto = null;
  if (linkCleared("youtube") && l.ytAuto) p.ytAuto = null;

  const changes = diffListing(l, p);
  let updated = (await repo.updateListing(id, p))!;
  await recordListingChanges(id, changes, "agent", actor.email);
  // Closed/Withdrawn archives the listing's social videos in the Reels service; back on market restores them.
  if (p.status !== undefined && p.status !== l.status) await onListingStatus(id, l.status, p.status);

  // Same follow-ups Convex scheduled after an edit.
  const jobs: { kind: string; payload: Record<string, unknown> }[] = [];
  const addressMoved = p.addressKey !== undefined && p.addressKey !== l.addressKey;
  const changed = (k: keyof ListingLinks) => p.links !== undefined && p.links[k] !== l.links[k];
  if (addressMoved || (p.liveDate !== undefined && p.liveDate !== l.liveDate)) jobs.push({ kind: "zillow.rollupListing", payload: { listingId: id } });
  if (changed("reel") || addressMoved) jobs.push({ kind: "reels.refresh", payload: { listingId: id } });
  if (changed("youtube") || addressMoved) jobs.push({ kind: "youtube.refresh", payload: { listingId: id } });
  if (contactChanged && (updated.sellerEmail || updated.sellerPhone)) jobs.push({ kind: "lofty.syncListingSeller", payload: { listingId: id } });
  await enqueueMany(jobs);

  // A new website or Reel link checks its launch step off.
  const ticks = [
    changed("website") && p.links?.website && (await tickLaunchStep(id, "landing", "Property website live", { byEmail: actor.email })),
    changed("reel") && p.links?.reel && (await tickLaunchStep(id, "reel", "Reel on Instagram", { byEmail: actor.email })),
  ];
  if (ticks.some(Boolean)) updated = (await repo.findListingById(id))!;

  return toListing(updated);
}

/** "Filled in automatically" on the listing page: recent Zillow report days and scan health. */
export async function zillowReports(actor: AuthUser, id: string) {
  return zillowReportsFor((await visible(actor, id)).l);
}

/** Forwarding setup: the Gmail confirmation code sent to the reports mailbox for this agent's address. */
export async function zillowForwardingCode(actor: AuthUser, email: string) {
  return { result: await forwardingCode(actor, email) };
}

/** "Paste from Zillow": numbers from the agent's own copy of the Zillow page (no automation touches Zillow). */
export async function zillowPaste(actor: AuthUser, id: string, text: string, url?: string) {
  const result = await pasteZillow(await mine(actor, id), text, url);
  if ("error" in result) throw badRequest(result.error);
  return result;
}

/** "Check Zillow now" on the listing page: queues one plain page check for the browser worker. */
export async function checkZillow(actor: AuthUser, id: string) {
  await mine(actor, id);
  const queued = await enqueueUnique(JOB_ZILLOW_CHECK, { listingId: id }, "listingId");
  return { queued, message: queued ? "Zillow check queued. Refresh in a minute." : "A Zillow check is already waiting for this listing." };
}

/** "Connect to Zillow" on the listing page: queues one stealth read (proxy + disguise + retries) for the browser worker. */
export async function connectZillow(actor: AuthUser, id: string) {
  await mine(actor, id);
  const queued = await enqueueUnique(JOB_ZILLOW_CONNECT, { listingId: id }, "listingId");
  if (!queued) return { queued, message: "Already connecting to Zillow for this listing." };
  await setZillowConnect(id, { at: new Date().toISOString(), state: "queued", message: "Waiting for the worker…" });
  await wakeWorker("zillow connect"); // the worker claims it now instead of at its next poll
  return { queued, message: "Connecting to Zillow. This can take a few minutes." };
}

/** "Link to Lofty" / "Try again" on the listing page. */
export async function linkLofty(actor: AuthUser, id: string) {
  const l = await mine(actor, id);
  if (!l.sellerEmail && !l.sellerPhone) throw badRequest("Add the seller's email or phone first.");
  await repo.updateListing(id, { loftyError: null, loftyAt: null });
  // Look up straight away (read-only) so the agent sees the result; if Lofty can't be reached, the job runner retries.
  try {
    await syncListingSeller(id, !!l.loftyLeadId);
  } catch {
    await enqueue("lofty.syncListingSeller", { listingId: id, force: !!l.loftyLeadId });
  }
  return toListing((await repo.findListingById(id))!);
}

export async function rotateLink(actor: AuthUser, id: string) {
  await mine(actor, id);
  return toListing((await repo.updateListing(id, { token: newToken() }))!);
}

export async function removeListing(actor: AuthUser, id: string) {
  await mine(actor, id);
  await onListingDeleted(id); // frees its videos in the Reels service
  await repo.deleteListing(id);
  // Its uploaded photos and videos (launch-desk module). The listing is gone either way.
  if (config.storage.isConfigured) await deletePrefix(`listing-media/${id}/`).catch(e => logger.warn("listing: media files not deleted", { listingId: id, error: String(e).slice(0, 200) }));
  return { ok: true };
}

export async function toggleStep(actor: AuthUser, id: string, key: string, done: boolean, note?: string | null) {
  await mine(actor, id);
  const r = await repo.changeListing(id, l => ({
    steps: LAUNCH_STEPS.map(def => {
      const s = l.steps.find(x => x.key === def.key) ?? { key: def.key, done: false };
      if (def.key !== key) return s;
      const next: LaunchStepState = { key, done };
      if (done) next.doneAt = new Date().toISOString();
      else if (s.done || s.byHand) next.byHand = true;
      const n = note !== undefined ? note : s.note;
      if (n) next.note = n;
      return next;
    }),
    ...(done ? stepEffects(l, key) : {}),
  }));
  if (!r) throw notFound("Listing not found.");
  await recordListingChanges(id, diffListing(r.before, r.patch), "agent", actor.email);
  if (r.after.status !== r.before.status) await onListingStatus(id, r.before.status, r.after.status);
  return toListing(r.after);
}

export async function saveMetrics(actor: AuthUser, id: string, wk: string, input: SaveMetricsInput) {
  const l = await mine(actor, id);
  if (wk > weekOf(Date.now())) throw badRequest("You can't enter numbers for a future week.");
  const { tiktokLink, facebookLink, ...n } = input;
  if (tiktokLink !== undefined || facebookLink !== undefined) {
    const links: ListingLinks = { ...l.links };
    for (const [k, v] of [["tiktok", tiktokLink], ["facebook", facebookLink]] as const) {
      if (v === undefined) continue;
      if (v === null) delete links[k];
      else links[k] = v;
    }
    await repo.updateListing(id, { links });
  }
  const cur = await repo.findMetric(id, wk);
  // Numbers filled automatically (Zillow emails, Instagram, YouTube) are kept as they are.
  const auto = cur?.auto ?? [];
  const values = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, v ?? null])) as Record<string, number | null>;
  if (auto.includes("zillow")) {
    values.zillowViews = cur?.zillowViews ?? null;
    values.zillowSaves = cur?.zillowSaves ?? null;
  }
  if (auto.includes("reel")) values.reelViews = cur?.reelViews ?? null;
  if (auto.includes("youtube")) values.youtubeViews = cur?.youtubeViews ?? null;
  if (auto.includes("tiktok")) values.tiktokViews = cur?.tiktokViews ?? null;
  if (auto.includes("facebook")) values.fbViews = cur?.fbViews ?? null;
  // Left out (an older app or Kohda) = unchanged.
  if (n.homesViews === undefined) values.homesViews = cur?.homesViews ?? null;
  if (n.homesFavorites === undefined) values.homesFavorites = cur?.homesFavorites ?? null;
  await repo.upsertMetric(id, wk, { ...values, auto, zillowDays: auto.length ? (cur?.zillowDays ?? null) : null, enteredByEmail: actor.email.toLowerCase() });
  await repo.touchListing(id);
  return { metrics: await repo.listMetrics(id) };
}

// ---------- Activity ----------

export async function addEvent(actor: AuthUser, id: string, a: AddEventInput) {
  await mine(actor, id);
  const e = await repo.insertEvent({ listingId: id, kind: a.kind, status: "published", title: a.title, body: a.body ?? null, when: a.when ?? null, source: "agent" });
  await repo.touchListing(id);
  return e;
}

async function insertShowingEvent(listingId: string, p: ParsedShowingInput, externalId: string | null) {
  const source = externalId ? "showingtime" : "agent";
  if (p.kind === "feedback") {
    const parts = [p.interest && `Interest: ${p.interest}`, p.priceOpinion && `Price: ${p.priceOpinion}`, p.rating && `Rating: ${p.rating}/5`].filter(Boolean);
    return repo.insertEvent({
      listingId,
      kind: "feedback",
      status: "pending",
      title: "Showing feedback",
      body: p.comments ?? null,
      interest: p.interest ?? null,
      priceOpinion: p.priceOpinion ?? null,
      rating: p.rating ?? null,
      when: p.when ?? null,
      agentOnly: [p.buyerAgent && `Buyer's agent: ${p.buyerAgent}`, parts.join(" · ")].filter(Boolean).join("\n") || null,
      source,
      externalId,
    });
  }
  return repo.insertEvent({
    listingId,
    kind: p.kind,
    status: "published",
    title: p.kind === "showing" ? "Showing scheduled" : "Showing cancelled",
    when: p.when ?? null,
    source,
    externalId,
  });
}

/**
 * A forwarded ShowingTime email (listing.showingtime-mail.ts): match the listing by MLS #, then by address;
 * unmatched ones wait in the showing inbox for admins. Feedback waits for the agent's review (they get an email).
 */
export async function ingestShowingEmail(externalId: string, subject: string, p: ParsedShowingInput) {
  const l = (p.mls ? await repo.findListingByMls(p.mls) : undefined) ?? (p.address ? (await repo.listingsByAddressKey(addressKey(p.address)))[0] : undefined);
  if (!l) {
    await repo.insertInbox({ externalId, subject: subject.slice(0, 200), address: p.address.slice(0, 200), mls: p.mls ?? null, parsed: p });
    return "unmatched" as const;
  }
  const ev = await insertShowingEvent(l.id, p, externalId);
  await repo.touchListing(l.id);
  if (ev.kind === "feedback") await notifyFeedbackToReview(l.id);
  return "matched" as const;
}

/** Agent pastes a ShowingTime email (fallback when the forward rule isn't set up). */
export async function addParsedShowing(actor: AuthUser, id: string, parsed: ParsedShowingInput) {
  await mine(actor, id);
  const e = await insertShowingEvent(id, parsed, null);
  await repo.touchListing(id);
  return e;
}

export async function setEventStatus(actor: AuthUser, eventId: string, status: "published" | "hidden" | "pending", body?: string | null) {
  const e = await repo.findEventById(eventId);
  if (!e) throw notFound("Activity item not found.");
  await mine(actor, e.listingId);
  const updated = await repo.updateEvent(eventId, { status, ...(body !== undefined ? { body } : {}) });
  await repo.touchListing(e.listingId);
  return updated;
}

export async function removeEvent(actor: AuthUser, eventId: string) {
  const e = await repo.findEventById(eventId);
  if (!e) return { ok: true };
  await mine(actor, e.listingId);
  await repo.deleteEvent(eventId);
  await repo.touchListing(e.listingId);
  return { ok: true };
}

// ---------- ShowingTime inbox (admins/ops) ----------

export async function listInbox() {
  return repo.listInbox(50);
}

export async function assignInbox(actor: AuthUser, inboxId: string, listingId: string) {
  const row = await repo.findInboxById(inboxId);
  if (!row) return { ok: true };
  await mine(actor, listingId);
  const ev = await insertShowingEvent(listingId, row.parsed as ParsedShowingInput, row.externalId);
  await repo.deleteInbox(inboxId);
  await repo.touchListing(listingId);
  // Filed feedback waits for the agent's review: tell them.
  if (ev.kind === "feedback") await notifyFeedbackToReview(listingId);
  return { ok: true };
}

// ---------- "Use one of your listings" picker (CMA, Reel Studio, Seller lists) ----------

/** Split a listing address into form fields ("2147 W Thomas St #2, Chicago, IL 60622"). */
function splitListingAddress(address: string) {
  const s = (address ?? "").trim();
  const zip = s.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] ?? "";
  let rest = zip ? s.replace(/[,\s]*\d{5}(?:-\d{4})?\s*$/, "") : s;
  const st = rest.match(/[,\s]+([A-Za-z]{2})\.?\s*$/);
  const known = isUsState(st?.[1]);
  const state = known ? st![1]!.toUpperCase() : "IL";
  if (known) rest = rest.slice(0, st!.index);
  const parts = rest
    .split(",")
    .map(x => x.trim())
    .filter(Boolean);
  let street = parts.shift() ?? "";
  let unit = "";
  const um = street.match(/\s*(?:#|\bunit\b|\bapt\.?\b|\bsuite\b)\s*([\w-]+)\s*$/i);
  if (um?.[1]) {
    unit = um[1].toUpperCase();
    street = street.slice(0, um.index).trim();
  }
  return { street, unit, city: parts.join(" "), state, zip };
}

export async function pickList(actor: AuthUser) {
  const [rows, openCma] = await Promise.all([
    repo.listListings({ agentEmail: actor.email.toLowerCase() }),
    // A listing can have one CMA under way at a time; the CMA request form hides those listings.
    openReportStatuses(),
  ]);
  const rank: Record<string, number> = { Active: 0, "Coming soon": 1, Preparing: 2, "Under contract": 3, Closed: 4, Withdrawn: 5 };
  return rows
    .map(l => {
      const address = formatFreeAddress(l.address);
      return {
        id: l.id,
        address,
        ...splitListingAddress(address),
        mlsNumber: l.mlsNumber ?? "",
        price: formatCents(l.priceCents) ?? "",
        status: l.status,
        agentName: l.agentName,
        agentEmail: l.agentEmail,
        coAgentNames: (l.coAgents ?? []).map(c => c.name),
        sellerName: l.sellerName,
        sellerEmail: l.sellerEmail ?? "",
        sellerPhone: l.sellerPhone ?? "",
        photoUrl: l.photoUrl ?? "",
        zillow: l.links.zillow ?? "",
        website: l.links.website ?? "",
        cmaOpen: openCma.get(l.id) ?? null,
      };
    })
    .sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
}

// ---------- Suggestions ("What we'd do next") ----------

async function ruleInput(l: ListingRow): Promise<RuleInput> {
  const [ev, m, oh] = await Promise.all([repo.listEvents(l.id), repo.listMetrics(l.id), countSignins(l.id)]);
  const views = Math.max(m.reduce((a, r) => a + (r.zillowViews ?? 0), 0), l.zillowPage?.views ?? 0);
  const saves = Math.max(m.reduce((a, r) => a + (r.zillowSaves ?? 0), 0), l.zillowPage?.saves ?? 0);
  return {
    views,
    saves,
    showings: showingCount(ev),
    offers: ev.filter(e => e.kind === "offer").length,
    dom: daysOn(l.liveDate),
    openHouseDone: !!l.steps.find(s => s.key === "openHouse")?.done,
    openHouseVisitors: oh,
    // Only published feedback, and only the words: never buyer-agent names.
    feedback: ev.filter(e => e.kind === "feedback" && e.status === "published").map(e => ({ text: `${e.title} ${e.body ?? ""}`, priceOpinion: e.priceOpinion })),
  };
}

export async function listSuggestions(actor: AuthUser, id: string) {
  const { l } = await visible(actor, id);
  const [all, input] = await Promise.all([repo.listSuggestions(id), ruleInput(l)]);
  const live = new Set(computeRules(input).map(r => r.ruleKey));
  return all.filter(r => r.status !== "dismissed").map(r => ({ ...r, stillTrue: r.ruleKey === "custom" || live.has(r.ruleKey) }));
}

/** Adds a draft for each rule that fires and has never been suggested for this listing. */
export async function refreshSuggestions(actor: AuthUser, id: string) {
  const l = await mine(actor, id);
  const have = new Set((await repo.listSuggestions(id)).map(r => r.ruleKey));
  const fresh = computeRules(await ruleInput(l)).filter(r => !have.has(r.ruleKey));
  const added = await repo.insertSuggestions(fresh.map(r => ({ listingId: id, ...r, status: "draft" })));
  return { added: added.length };
}

export async function addSuggestion(actor: AuthUser, id: string, a: { title: string; why: string; action: string }) {
  await mine(actor, id);
  const [row] = await repo.insertSuggestions([{ listingId: id, ruleKey: "custom", ...a, status: "draft" }]);
  return row!;
}

export async function updateSuggestion(actor: AuthUser, suggestionId: string, a: UpdateSuggestionInput): Promise<ListingSuggestionRow | { ok: true }> {
  const s = await repo.findSuggestionById(suggestionId);
  if (!s) throw notFound("Suggestion not found.");
  await mine(actor, s.listingId);
  // Dismissed rule suggestions stay as a tombstone so the rule doesn't add them again.
  if (a.status === "dismissed" && s.ruleKey === "custom") {
    await repo.deleteSuggestion(suggestionId);
    await repo.touchListing(s.listingId);
    return { ok: true };
  }
  const patch: Parameters<typeof repo.updateSuggestion>[1] = {};
  if (a.title !== undefined) patch.title = a.title;
  if (a.why !== undefined) patch.why = a.why;
  if (a.action !== undefined) patch.action = a.action;
  if (a.status !== undefined) {
    patch.status = a.status;
    if (a.status !== "published") patch.approvedAt = null;
  }
  const row = await repo.updateSuggestion(suggestionId, patch);
  await repo.touchListing(s.listingId);
  return row!;
}

// ---------- Seller side (public, token-gated, no login) ----------

async function byToken(token: string): Promise<ListingRow | undefined> {
  return token.length < 20 ? undefined : repo.findListingByToken(token);
}

export async function portal(token: string) {
  const l = await byToken(token);
  if (!l) return null;
  const [events, metrics, oh, suggestions, agent, ads] = await Promise.all([
    repo.listEvents(l.id),
    repo.listMetrics(l.id),
    countSignins(l.id),
    repo.listSuggestions(l.id),
    users.findActiveUserByEmail(l.agentEmail),
    publicAds(l.id),
  ]);
  const pub = events.filter(e => e.status === "published");
  const lastActivity = new Date(
    Math.max(l.updatedAt.getTime(), ...events.map(e => e.createdAt.getTime()), ...metrics.map(m => m.updatedAt.getTime())),
  );
  return {
    address: formatFreeAddress(l.address),
    price: formatCents(l.priceCents) ?? null,
    status: l.status,
    photoUrl: l.photoUrl,
    liveDate: l.liveDate,
    links: l.links,
    sellerFirstName: l.sellerName.split(/\s+/)[0] ?? l.sellerName,
    agent: { name: l.agentName, phone: agent?.phone ?? null, email: agent?.email ?? l.agentEmail },
    steps: l.steps.map(s => ({ key: s.key, done: s.done, doneAt: s.doneAt ?? null, note: s.note ?? null })),
    metrics: metrics.map(m => ({ weekOf: m.weekOf, ...metricNumbers(m), auto: m.auto, updatedAt: m.updatedAt })),
    counts: {
      showings: showingCount(events),
      feedback: pub.filter(e => e.kind === "feedback").length,
      openHouse: oh,
    },
    events: pub
      .filter(e => e.kind !== "cancelled")
      .slice(0, 60)
      .map(e => ({ id: e.id, kind: e.kind, title: e.title, body: e.body, interest: e.interest, priceOpinion: e.priceOpinion, rating: e.rating, when: e.when, createdAt: e.createdAt })),
    ads,
    social: { reelCheckedAt: l.reelAuto?.checkedAt ?? null, youtubeCheckedAt: l.ytAuto?.checkedAt ?? null },
    suggestions: suggestions
      .filter(r => r.status === "published")
      .map(r => ({ id: r.id, title: r.title, why: r.why, action: r.action, approvedAt: r.approvedAt })),
    zillowTotals: l.zillowPage?.views != null ? { views: l.zillowPage.views, saves: l.zillowPage.saves ?? 0 } : null,
    homesTag: homesTag(l.homesPage),
    updatedAt: lastActivity,
  };
}

/** The seller opened their page (recorded at most every 10 minutes). */
export async function markSeen(token: string) {
  const l = await byToken(token);
  if (l && (!l.sellerLastSeenAt || Date.now() - l.sellerLastSeenAt.getTime() > 10 * 60e3)) {
    await repo.updateListing(l.id, { sellerLastSeenAt: new Date(), updatedAt: l.updatedAt });
  }
  return { ok: true };
}

export async function approvePlan(token: string) {
  const l = await byToken(token);
  if (!l) throw notFound("This link has expired. Ask your agent for a new one.");
  const open = (await repo.listSuggestions(l.id)).filter(r => r.status === "published" && !r.approvedAt);
  if (!open.length) return { ok: true };
  const now = new Date();
  await repo.approveSuggestions(
    open.map(r => r.id),
    now,
  );
  await repo.insertEvent({
    listingId: l.id,
    kind: "approval",
    status: "published",
    source: "seller",
    title: `${l.sellerName.split(/\s+/)[0]} approved the plan`,
    body: open.map(r => `• ${r.title}`).join("\n"),
  });
  await repo.touchListing(l.id);
  await mailPlanApproved({ id: l.id, address: formatFreeAddress(l.address), agentEmail: l.agentEmail }, open.map(r => r.title));
  return { ok: true };
}

// ---------- For other modules ----------

/** Listings open houses can be held on (Coming soon / Active), newest first. */
export async function openHouseListings(actor: AuthUser) {
  return (await repo.listListings({ agentEmail: actor.email }))
    .filter(l => l.status === "Coming soon" || l.status === "Active")
    .map(l => ({ id: l.id, address: formatFreeAddress(l.address), agentName: l.agentName }));
}

/** One listing's address and agent (any agent may host an open house on a team listing). */
export async function listingForOpenHouse(actor: AuthUser, id: string) {
  const l = await mine(actor, id);
  return l ? { id: l.id, address: formatFreeAddress(l.address), agentName: l.agentName } : undefined;
}

/** A listing the user may manage (their listing team); 404 otherwise. For other modules. */
export async function manageableListing(actor: AuthUser, id: string) {
  const l = await mine(actor, id);
  return { listing: l, staff: isStaff(actor), address: formatFreeAddress(l.address), price: formatCents(l.priceCents) };
}

/** A listing's basic facts, by id (for the CMA Builder's background jobs; no access check). */
export async function listingInfoById(id: string) {
  const l = await repo.findListingById(id);
  return l ? { id: l.id, address: formatFreeAddress(l.address), priceCents: l.priceCents, status: l.status, agentName: l.agentName, agentEmail: l.agentEmail, photoUrl: l.photoUrl } : undefined;
}

/** The listing a seller link opens (undefined when the token is unknown). */
export async function listingIdForToken(token: string): Promise<string | undefined> {
  return (await byToken(token))?.id;
}

/** Marketing activity for the CMA Builder's context panel (kept separate from the valuation). */
export async function marketingActivity(listingId: string) {
  const [events, metrics, openHouse] = await Promise.all([repo.listEvents(listingId), repo.listMetrics(listingId), countSignins(listingId)]);
  const latest = [...metrics].sort((a, b) => b.weekOf.localeCompare(a.weekOf))[0] ?? null;
  const sum = (k: keyof ListingMetricRow) => metrics.reduce((acc, m) => acc + ((m[k] as number | null) ?? 0), 0);
  return {
    showings: showingCount(events),
    feedback: events.filter(e => e.kind === "feedback" && e.status === "published").length,
    offers: events.filter(e => e.kind === "offer").length,
    openHouse,
    priceOpinions: events.filter(e => e.kind === "feedback" && e.priceOpinion).map(e => e.priceOpinion!).slice(0, 30),
    latestWeek: latest ? { weekOf: latest.weekOf, ...metricNumbers(latest) } : null,
    totals: { zillowViews: sum("zillowViews"), zillowSaves: sum("zillowSaves"), adViews: sum("adViews"), adClicks: sum("adClicks") },
  };
}

/**
 * A launch step ticks itself from something that happened in the Hub (photos in, copy approved, MLS active, an ad
 * live, seven days on the market). Never un-ticks. False when nothing changed. `daily`: a date-based tick, which leaves
 * a step alone once a person has un-ticked it.
 */
export async function tickLaunchStep(listingId: string, key: string, note?: string, opts: { byEmail?: string; daily?: boolean } = {}): Promise<boolean> {
  const r = await repo.changeListing(listingId, l => {
    const s = l.steps.find(x => x.key === key) ?? { key, done: false };
    if (s.done || (opts.daily && s.byHand)) return undefined;
    const done: LaunchStepState = { key, done: true, doneAt: new Date().toISOString(), ...(s.note || note ? { note: s.note ?? note!.slice(0, 300) } : {}) };
    return { steps: LAUNCH_STEPS.map(d => (d.key === key ? done : l.steps.find(x => x.key === d.key) ?? { key: d.key, done: false })), ...stepEffects(l, key) };
  });
  if (!r) return false;
  await recordListingChanges(listingId, diffListing(r.before, r.patch), "agent", opts.byEmail);
  if (r.after.status !== r.before.status) await onListingStatus(listingId, r.before.status, r.after.status);
  return true;
}

/** What else a finished step means: Coming Soon and Live on MLS move the listing's status (and set the live date). */
function stepEffects(l: ListingRow, key: string): { status?: string; liveDate?: string } {
  if (key === "comingSoon" && l.status === "Preparing") return { status: "Coming soon" };
  if (key !== "mls") return {};
  return { ...(l.liveDate ? {} : { liveDate: chicagoDay() }), ...(l.status === "Preparing" || l.status === "Coming soon" ? { status: "Active" } : {}) };
}

/** For the Launch desk: the listing team, or the office (listings.manage) entering it in MLS. Everyone else: not found. */
export async function launchListing(actor: AuthUser, id: string) {
  const l = await repo.findListingById(id);
  const onTeam = !!l && onListingTeam(l, actor.email);
  if (!l || !(onTeam || isStaff(actor))) throw notFound("Listing not found.");
  return { listing: l, onTeam };
}

/** For the Launch desk: change its own columns (and the MLS #), logged like any other listing edit. */
export async function changeLaunch(id: string, change: Parameters<typeof repo.changeListing>[1], byEmail?: string) {
  const r = await repo.changeListing(id, change);
  if (r) await recordListingChanges(id, diffListing(r.before, r.patch), "agent", byEmail);
  return r;
}

export const openListings = () => repo.listOpen();

/** Saves the social video links (Instagram = the "Instagram Reel" link in Details). null clears one. */
export async function setSocialLinks(listingId: string, links: { reel: string | null; youtube: string | null; tiktok: string | null; facebook: string | null }) {
  const l = await repo.findListingById(listingId);
  if (!l) throw notFound("Listing not found.");
  const next: ListingLinks = { ...l.links };
  for (const [k, v] of Object.entries(links) as [keyof ListingLinks, string | null][]) {
    if (v) next[k] = v;
    else delete next[k];
  }
  const saved = (await repo.updateListing(listingId, { links: next }))!;
  if (next.reel && next.reel !== l.links.reel) await tickLaunchStep(listingId, "reel", "Reel on Instagram");
  return saved;
}

const SOCIAL_FIELDS = { reel: "reelViews", youtube: "youtubeViews", tiktok: "tiktokViews", facebook: "fbViews" } as const;

/** Writes fetched views into this week's numbers (lifetime totals), marked automatic. */
export async function applySocialViews(listingId: string, views: Partial<Record<keyof typeof SOCIAL_FIELDS, number | null>>) {
  const wk = weekOf(Date.now());
  const cur = await repo.findMetric(listingId, wk);
  const values: Record<string, number | null> = {};
  for (const k of [...(Object.keys(SOCIAL_FIELDS) as (keyof typeof SOCIAL_FIELDS)[]), "zillowViews", "zillowSaves", "mlsSaved", "mlsMaybe", "mlsNotInterested", "adViews", "adClicks", "homesViews", "homesFavorites"]) {
    const field = (k in SOCIAL_FIELDS ? SOCIAL_FIELDS[k as keyof typeof SOCIAL_FIELDS] : k) as keyof ListingMetricRow;
    values[field] = (cur?.[field] as number | null | undefined) ?? null;
  }
  const auto = new Set(cur?.auto ?? []);
  for (const [k, v] of Object.entries(views) as [keyof typeof SOCIAL_FIELDS, number | null][]) {
    if (v == null) continue;
    values[SOCIAL_FIELDS[k]] = v;
    auto.add(k);
  }
  await repo.upsertMetric(listingId, wk, { ...values, auto: [...auto], zillowDays: cur?.zillowDays ?? null, enteredByEmail: cur?.enteredByEmail ?? "auto" });
  await repo.touchListing(listingId);
}

// ---------- Emails (scheduled + alerts) ----------

/** Agent alert: feedback waiting for review on this listing (used when feedback arrives without them). */
export async function notifyFeedbackToReview(listingId: string) {
  const l = await repo.findListingById(listingId);
  if (!l) return;
  const pending = (await repo.listEvents(listingId)).filter(e => e.status === "pending").length;
  // Everyone on the listing team gets the alert.
  if (pending) for (const email of [l.agentEmail, ...(l.coAgents ?? []).map(c => c.email)]) await mailFeedbackToReview({ id: l.id, address: formatFreeAddress(l.address), agentEmail: email }, pending);
}

/** Planned-mail job (queued by older code): send the "seller approved the plan" email. */
export async function sendPlanApprovedMail(listingId: string, titles: string[]) {
  const l = await repo.findListingById(listingId);
  if (l) await mailPlanApproved({ id: l.id, address: formatFreeAddress(l.address), agentEmail: l.agentEmail }, titles);
}

/** Live listings with this week's status, the last numbers and 7-day activity (weekly emails). */
export async function liveListingDigest(): Promise<DigestRow[]> {
  return digest();
}

async function digest(): Promise<DigestRow[]> {
  const wk = weekOf(Date.now());
  const prev = weekOf(Date.now() - 7 * 864e5);
  const weekAgo = Date.now() - 7 * 864e5;
  const rows = await repo.listLive();
  return Promise.all(
    rows.map(async l => {
      const [m, ev] = await Promise.all([repo.listMetrics(l.id), repo.listEvents(l.id)]);
      const last = m.find(x => x.weekOf === prev) ?? [...m].sort((a, b) => b.weekOf.localeCompare(a.weekOf))[0] ?? null;
      const homes = [...m].reverse().find(x => x.homesViews != null || x.homesFavorites != null); // totals so far: the newest typed
      return {
        id: l.id,
        address: formatFreeAddress(l.address),
        agentEmail: l.agentEmail,
        agentName: l.agentName,
        sellerName: l.sellerName,
        sellerEmail: l.sellerEmail,
        weeklyEmail: l.weeklyEmail,
        token: l.token,
        hasThisWeek: m.some(x => x.weekOf === wk && x.enteredByEmail !== "auto"),
        showings7: ev.filter(e => e.kind === "showing" && e.createdAt.getTime() > weekAgo).length,
        feedback7: ev.filter(e => e.kind === "feedback" && e.status === "published" && e.createdAt.getTime() > weekAgo).length,
        stepsDone: l.steps.filter(s => s.done).length,
        stepsTotal: l.steps.length,
        last: last ? { zillowViews: last.zillowViews, zillowSaves: last.zillowSaves, zillowEstimated: last.auto.includes("zillow-estimate"), mlsSaved: last.mlsSaved, mlsMaybe: last.mlsMaybe, mlsNotInterested: last.mlsNotInterested, adViews: last.adViews } : null,
        homes: homes ? { views: homes.homesViews, favorites: homes.homesFavorites } : null,
        homesTag: homesTag(l.homesPage)?.name ?? null,
      };
    }),
  );
}

/** Monday ~9am Chicago: agents with live listings missing this week's numbers. */
export async function runMondayReminders() {
  return mailMondayReminders(await digest());
}

/** Tuesday ~10am Chicago: ops get the listings still missing numbers. */
export async function runTuesdayNudge() {
  return mailTuesdayNudge(await digest(), await users.listEmailsByRoles(["ops"]));
}

/** Monday ~5pm Chicago: weekly report to sellers who switched it on (with their published CMA, if any). */
export async function runSellerWeekly() {
  const rows = await digest();
  const withCma = await Promise.all(rows.map(async r => (r.weeklyEmail && r.sellerEmail ? { ...r, cma: await publishedSummary(r.id).catch(() => null) } : r)));
  return mailSellerWeekly(withCma);
}

/** One listing for another module, with no access check: the caller checks. */
export const listingById = (id: string) => repo.findListingById(id);

/** The listings a person is on (listing agent or co-listing agent), newest first. */
export const teamListings = (actor: AuthUser) => repo.listListings({ agentEmail: actor.email });
