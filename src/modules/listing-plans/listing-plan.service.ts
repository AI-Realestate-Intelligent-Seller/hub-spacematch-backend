// Neighborhood & marketing plan: agent side (load, request a build) and the jobs that build it.
// Was convex/listingPlans.ts. The build itself is in listing-plan.build.ts and runs in the worker.
import type { AuthUser } from "../../types/auth.js";
import { badRequest } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { wakeWorker } from "../cma-builder/worker-wake.js";
import { enqueueUnique } from "../jobs/job.service.js";
import { formatCents, ownedListing } from "../listings/listing.service.js";
import { findListingById } from "../listings/listing.repository.js";
import { buildPlan, MICHAEL_PROMPT } from "./listing-plan.build.js";
import type { ListingPlanRow } from "./listing-plan.model.js";
import * as repo from "./listing-plan.repository.js";
import { can } from "../../shared/permissions.js";

export const JOB_PLAN_BUILD = "listingPlans.build";
export const JOB_PLAN_AUTO = "listingPlans.autoQueue";
const MAX_BUILDS_PER_LISTING = 6; // staff are not capped
const STALE_MS = 15 * 60 * 1000; // a build stuck longer than this can be restarted
const isStaff = (u: AuthUser) => can(u, "listings.manage");
const ms = (d: Date | null | undefined) => (d ? d.getTime() : undefined);

/** The plan as the page reads it (timestamps in ms, like the old Convex row). */
function toPlan(p: ListingPlanRow) {
  return {
    _id: p.id,
    listingId: p.listingId,
    status: p.status,
    step: p.step ?? undefined,
    neighborhood: p.neighborhood ?? undefined,
    notes: p.notes ?? undefined,
    error: p.error ?? undefined,
    builds: p.builds,
    facts: p.facts ?? undefined,
    plan: p.plan ?? undefined,
    startedAt: ms(p.startedAt),
    finishedAt: ms(p.finishedAt),
    createdAt: p.createdAt.getTime(),
    updatedAt: p.updatedAt.getTime(),
  };
}

/** GET /listings/:id/plan */
export async function forListing(actor: AuthUser, listingId: string) {
  const l = await ownedListing(actor, listingId);
  const p = await repo.findByListing(l.id);
  return {
    listing: { _id: l.id, address: l.address, price: formatCents(l.priceCents) ?? null, mlsNumber: l.mlsNumber ?? undefined, agentName: l.agentName, status: l.status },
    plan: p ? toPlan(p) : null,
    buildsLeft: isStaff(actor) ? null : Math.max(0, MAX_BUILDS_PER_LISTING - (p?.builds ?? 0)),
    prompt: MICHAEL_PROMPT,
  };
}

async function queue(listingId: string, email: string, staff: boolean, neighborhood?: string, notes?: string) {
  const p = await repo.findByListing(listingId);
  if (p && (p.status === "queued" || p.status === "building") && Date.now() - p.updatedAt.getTime() < STALE_MS) {
    throw badRequest("Your plan is already being built. It takes a few minutes.");
  }
  if (p && !staff && p.builds >= MAX_BUILDS_PER_LISTING) {
    throw badRequest(`This listing has used its ${MAX_BUILDS_PER_LISTING} plan builds. Ask Michael or ops if you need another.`);
  }
  await repo.upsert(listingId, {
    status: "queued",
    step: "Starting…",
    neighborhood: neighborhood ?? null,
    notes: notes ?? null,
    requestedByEmail: email.toLowerCase(),
    error: null,
    builds: (p?.builds ?? 0) + 1,
    startedAt: new Date(),
    finishedAt: null,
  });
  await enqueueUnique(JOB_PLAN_BUILD, { listingId }, "listingId");
  await wakeWorker("listing plan");
}

/** POST /listings/:id/plan: build or rebuild, with the agent's optional hints. */
export async function request(actor: AuthUser, listingId: string, input: { neighborhood?: string; notes?: string }) {
  const l = await ownedListing(actor, listingId);
  await queue(l.id, actor.email, isStaff(actor), input.neighborhood, input.notes);
  return forListing(actor, l.id);
}

/** Job "listingPlans.autoQueue" (queued when a listing is created): every new listing gets a plan without a tap. */
export async function autoQueue(listingId: string, email: string) {
  const l = await findListingById(listingId);
  if (!l || l.sellerEmail?.endsWith("@example.com")) return; // e2e listings stay free
  if (await repo.findByListing(listingId)) return;
  await queue(listingId, email || l.agentEmail, false);
}

/** Job "listingPlans.build" (worker): runs the pipeline and saves progress, facts and the plan. */
export async function runBuild(listingId: string) {
  const l = await findListingById(listingId);
  const p = await repo.findByListing(listingId);
  if (!l || !p) return;
  try {
    const result = await buildPlan({ listing: l, price: formatCents(l.priceCents) ?? null, neighborhood: p.neighborhood, notes: p.notes }, (step, facts) =>
      repo.update(listingId, { status: "building", step, ...(facts ? { facts } : {}) }),
    );
    await repo.update(listingId, { status: "ready", step: null, error: null, facts: result.facts, plan: result.plan, finishedAt: new Date() });
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 400);
    logger.warn("listing plan build failed", { listingId, error: message });
    await repo.update(listingId, { status: "error", error: message, step: null });
  }
}
