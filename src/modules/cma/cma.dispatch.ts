// Older CMA requests (cma_requests) → the listing-based CMA Builder. The old Viktor worker that picked up the
// "Queued" requests is gone, so each one is moved here: find the agent's listing at the address (or add a
// "Preparing" one), turn the request's answers into a builder subject + instructions, and start a builder
// report as that agent. The request then shows "Building" and follows the builder report's status.
//   - the lease form calls moveRequest right after saving (with the listing the agent picked);
//   - "Start in CMA Builder" on a request, and the admin "Start queued" button, call it on demand;
//   - the cron moves a few of the oldest each run, so a backlog is spread out (and so is the Firecrawl spend).
import { logger } from "../../utils/logger.js";
import type { AuthUser, Role } from "../../types/auth.js";
import { HttpError, badRequest, conflict, forbidden, notFound } from "../../utils/http-error.js";
import * as builder from "../cma-builder/cma-builder.service.js";
import * as builderRepo from "../cma-builder/cma-builder.repository.js";
import { CONDITIONS, type Condition, type PropertyType } from "../cma-builder/cma-builder.types.js";
import { requestBody, type RequestInput } from "../cma-builder/cma-builder.validation.js";
import { cmaListingFor } from "../listings/listing.service.js";
import { findActiveUser, findActiveUserByEmail } from "../users/user.service.js";
import { notifyAgentStatus } from "./cma.mail.js";
import type { CmaRequestRow } from "./cma.model.js";
import * as repo from "./cma.repository.js";
import { can } from "../../shared/permissions.js";

const isAdmin = (u: AuthUser) => can(u, "cma.manage") || can(u, "cma.run");
const MAX_INSTRUCTIONS = 2000;

const RESIDENTIAL_TYPE: Record<string, PropertyType> = { "Single-family": "single_family", Townhome: "townhome", Condo: "condo", "2–4 unit": "multi_2_4" };
const COMMERCIAL_CONDITION: Record<string, Condition> = {
  "Needs major work": "Needs work", "Dated but functional": "Original / dated", "Average / well maintained": "Average / well maintained",
  "Recently renovated": "Fully renovated", "New construction": "Fully renovated",
};
const LEASE_LABELS: Record<string, string> = {
  clientRole: "Client", floor: "Floor", parking: "Parking", laundry: "Laundry", pets: "Pets", furnished: "Furnished",
  utilitiesIncluded: "Utilities included", amenities: "Amenities", spaceSf: "Space SF", buildingSf: "Building SF", suite: "Suite",
  frontage: "Frontage", ceilingHeight: "Ceiling height", docks: "Docks", zoning: "Zoning", currentUse: "Current use",
  leaseStructure: "Lease structure", camEstimate: "CAM estimate", tiExpectation: "TI expectation", features: "Features",
  currentRent: "Current rent", askingRent: "Rent wanted", availableDate: "Available", leaseTerm: "Lease term", recentUpdates: "Recent updates",
};

const num = (v?: string | null) => {
  const n = Number((v ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
};
/** "650k", "$1.2 million", "$2,400/mo" → dollars. */
export function dollars(v?: string | null, min = 1000): number | null {
  const s = (v ?? "").toLowerCase().replace(/[$,\s]/g, "");
  const m = s.match(/^(\d+(?:\.\d+)?)(k|m|million|thousand)?/);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "k" || m[2] === "thousand" ? 1_000 : m[2] === "m" || m[2] === "million" ? 1_000_000 : 1);
  return n >= min ? Math.round(n) : null;
}
const garageSpaces = (v?: string | null) => {
  const s = (v ?? "").toLowerCase();
  if (!s.trim()) return null;
  if (/\b(no|none)\b/.test(s)) return 0;
  const n = s.match(/(\d+)/);
  return n ? Math.min(20, Number(n[1])) : null;
};
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export type Kind = "seller" | "buyer" | "lease";
export const kindOf = (r: Pick<CmaRequestRow, "reportType" | "kind" | "purpose">): Kind =>
  r.reportType === "lease" ? "lease" : r.kind === "residential" && r.purpose === "Buyer offer support" ? "buyer" : "seller";

/** Pure: an older request → the builder's subject and instructions (same mapping as the /new form). */
export function builderFields(r: CmaRequestRow): { address: string; subject: RequestInput["subject"]; instructions: string | null } {
  const commercial = r.kind === "commercial";
  const lease = r.lease ?? {};
  const kind = kindOf(r);
  const street = `${r.street.trim()}${r.unit?.trim() ? ` #${r.unit.trim().replace(/^#/, "")}` : ""}`;
  const state = (r.state || "IL").trim().toUpperCase();
  const address = `${street}, ${r.city.trim()}, ${state} ${r.zip.trim()}`.trim();
  const full = num(r.bathsFull);
  const half = num(r.bathsHalf);
  const sqftRaw = num(commercial ? (r.commercial?.buildingSf ?? r.sqft) : r.sqft);
  const sqft = sqftRaw !== null && sqftRaw >= 200 && sqftRaw <= 50_000 ? Math.round(sqftRaw) : null;
  const condition = commercial ? (COMMERCIAL_CONDITION[r.condition] ?? null) : (CONDITIONS as readonly string[]).includes(r.condition) ? (r.condition as Condition) : null;
  const propertyType: PropertyType = commercial ? (/land/i.test(r.propertyType) ? "land" : "other") : (RESIDENTIAL_TYPE[r.propertyType] ?? (/condo|apartment|high-rise/i.test(r.propertyType) ? "condo" : /town/i.test(r.propertyType) ? "townhome" : /2|3|4|multi|flat/i.test(r.propertyType) ? "multi_2_4" : /house|single/i.test(r.propertyType) ? "single_family" : "other"));
  const beds = commercial ? null : num(r.beds);
  const year = num(r.yearBuilt);
  const features = [
    ...r.upgrades.map(u => `${u.item}${u.year ? ` (${u.year})` : ""}${u.notes ? `: ${u.notes}` : ""}`),
    r.basement ? `Basement: ${r.basement}` : "",
    r.garage ? `Garage: ${r.garage}` : "",
    r.hoaDues ? `HOA: ${r.hoaDues}` : "",
    ...(kind === "lease" ? ["parking", "laundry", "pets", "furnished"].map(k => (lease[k] ? `${LEASE_LABELS[k]}: ${lease[k]}` : "")) : []),
  ].filter(Boolean).map(x => clip(x, 60)).slice(0, 20);

  const subject: RequestInput["subject"] = {
    address,
    street,
    city: r.city.trim() || null,
    state,
    zip: r.zip.trim() || null,
    propertyType,
    beds: beds !== null && beds <= 30 ? beds : null,
    baths: full === null && half === null ? null : (full ?? 0) + 0.5 * (half ?? 0),
    sqft,
    lotSqft: commercial ? (num(r.commercial?.landSf) ?? null) : null,
    yearBuilt: year !== null && year >= 1700 && year <= new Date().getFullYear() + 2 ? Math.round(year) : null,
    condition,
    garageSpaces: garageSpaces(r.garage ?? lease.parking),
    // A lease's asking price is the monthly rent the owner wants.
    askingPrice: kind === "lease" ? dollars(lease.askingRent ?? r.sellerPriceExpectation, 100) : dollars(r.sellerPriceExpectation),
    mlsNumber: null,
    features,
  } as RequestInput["subject"];

  const line = (label: string, v?: string | null) => (v?.trim() ? `${label}: ${v.trim()}` : "");
  const instructions = [
    kind === "lease" ? `Lease analysis${commercial ? ` (commercial: ${r.propertyType})` : ""}. Value the monthly rent.` : commercial ? `Commercial property: ${r.propertyType}. Value by sales comparison.` : "",
    sqftRaw !== null && sqftRaw > 50_000 ? `Building size: ${Math.round(sqftRaw).toLocaleString("en-US")} sq ft.` : "",
    ...(kind === "lease" ? Object.entries(lease).filter(([k, v]) => v && LEASE_LABELS[k] && !["parking", "laundry", "pets", "furnished"].includes(k)).map(([k, v]) => line(LEASE_LABELS[k]!, v)) : []),
    ...(commercial && kind !== "lease" ? Object.entries(r.commercial ?? {}).filter(([, v]) => v).map(([k, v]) => line(k, v)) : []),
    line("Other upgrades", r.otherUpgrades),
    line("Known issues", r.knownIssues),
    line("Purpose", r.purpose),
    line("Timeline", r.timeline),
    line("Needed by", r.neededBy),
    commercial ? "" : line("Schools", r.schools),
    r.investor ? `Investor request: ${Object.entries(r.investor).map(([k, v]) => `${k}: ${v}`).join("; ")}` : "",
    line("Comp preferences", r.compNotes),
    line("Additional information", r.notes),
  ].filter(Boolean).join("\n");
  return { address, subject, instructions: instructions ? clip(instructions, MAX_INSTRUCTIONS) : null };
}

/** The Hub account the request belongs to (who submitted it, else the agent named on it). */
async function agentOf(r: CmaRequestRow): Promise<AuthUser | null> {
  const u = (r.userId ? await findActiveUser(r.userId) : undefined) ?? (await findActiveUserByEmail(r.agentEmail));
  // A request filed by an admin for an agent runs as the agent when the agent has an account.
  const agent = u && u.email.toLowerCase() !== r.agentEmail.toLowerCase() ? ((await findActiveUserByEmail(r.agentEmail)) ?? u) : u;
  return agent ? { id: agent.id, email: agent.email, name: agent.name, role: agent.role as Role } : null;
}

const message = (e: unknown) => (e instanceof HttpError ? e.message : "Something went wrong starting the CMA.");

export type MoveResult = { id: string; status: string; statusNote: string | null; listingId?: string; reportId?: string };

/**
 * Moves one request into the CMA Builder. `listingId`: the listing the agent picked (lease form); otherwise the
 * agent's listing at the address is used, or a new "Preparing" one is added. Never throws for a request that
 * can't be built (no account, bad facts): the request gets "Needs info" with the reason instead.
 */
export async function moveRequest(r: CmaRequestRow, opts: { listingId?: string; by?: AuthUser } = {}): Promise<MoveResult> {
  if (r.builderReportId) return { id: r.id, status: r.status, statusNote: r.statusNote, listingId: r.builderListingId ?? undefined, reportId: r.builderReportId };
  const needsInfo = async (note: string): Promise<MoveResult> => {
    const u = await repo.updateRequest(r.id, { status: "needs_info", statusNote: note });
    await notifyAgentStatus(u, "needs_info", note).catch(() => {});
    return { id: r.id, status: u.status, statusNote: u.statusNote };
  };
  const agent = await agentOf(r);
  if (!agent) return needsInfo(`No Hub account for ${r.agentEmail}. An admin can move this request to an agent with an account.`);
  const kind = kindOf(r);
  const { address, subject, instructions } = builderFields(r);
  try {
    const listingId = opts.listingId ?? (await cmaListingFor(agent, address, r.clientName)).id;
    const d = await builder.defaults(agent, listingId);
    const available = (id: string) => d.providers.some(p => p.id === id && p.available);
    // Lease: rental listings for homes, hand-entered comparables otherwise. Sale: the builder's usual source.
    const provider = kind === "lease" ? (r.kind === "residential" && available(builder.RENTALS) ? builder.RENTALS : "manual") : d.params.provider;
    const parsed = requestBody.safeParse({
      ...d.params,
      provider,
      propertyTypes: [subject.propertyType],
      statuses: kind === "lease" ? ["active"] : d.params.statuses,
      instructions,
      subject,
      reportType: kind,
      reportStyle: "full",
      ...(kind === "buyer" && r.clientName ? { buyerName: r.clientName.slice(0, 120) } : {}),
    });
    if (!parsed.success) return needsInfo(`Couldn't start the CMA: ${parsed.error.issues[0]?.message ?? "check the property details"}.`);
    let reportId: string;
    let note: string;
    try {
      const started = await builder.request(agent, listingId, parsed.data, { fromRequest: true });
      reportId = started.id;
      note = "Moved to the CMA Builder. Collecting comparables.";
    } catch (e) {
      // The listing already has a CMA in progress: follow that one.
      const open = e instanceof HttpError && e.status === 409 ? await builderRepo.findOpenReport(listingId) : undefined;
      if (!open) throw e;
      reportId = open.id;
      note = `Following the CMA already in progress on this listing (version ${open.version}).`;
    }
    const u = await repo.updateRequest(r.id, { status: "building", statusNote: note, builderListingId: listingId, builderReportId: reportId, pickedUpAt: new Date() });
    logger.info("cma request moved to the builder", { requestId: r.id, listingId, reportId, by: opts.by?.email ?? "cron" });
    return { id: r.id, status: u.status, statusNote: u.statusNote, listingId, reportId };
  } catch (e) {
    logger.warn("cma request not moved", { requestId: r.id, error: String(e) });
    return needsInfo(message(e));
  }
}

/** "Start in CMA Builder" on one request: its agent, or an admin. */
export async function startOne(actor: AuthUser, id: string): Promise<MoveResult> {
  const r = await repo.findRequest(id);
  if (!r) throw notFound("CMA request not found.");
  const mine = r.userId === actor.id || r.agentEmail.toLowerCase() === actor.email.toLowerCase();
  if (!mine && !isAdmin(actor)) throw forbidden("Only the agent or an admin can start this CMA.");
  if (r.builderReportId) return { id: r.id, status: r.status, statusNote: r.statusNote, listingId: r.builderListingId ?? undefined, reportId: r.builderReportId };
  if (!["submitted", "revision", "needs_info", "failed"].includes(r.status)) throw conflict(r.status === "approval" ? "This request is waiting for an admin to approve it." : "This request isn't waiting in the queue.");
  return moveRequest(r, { by: actor });
}

/** Moves up to `limit` of the oldest queued requests (admin button and cron). */
export async function dispatchQueued(limit = 3, by?: AuthUser): Promise<{ moved: number; needsInfo: number; results: MoveResult[] }> {
  if (by && !isAdmin(by)) throw forbidden("Only admins can start the queue.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw badRequest("Start 1 to 25 requests at a time.");
  const results: MoveResult[] = [];
  for (const r of await repo.listToDispatch(limit)) results.push(await moveRequest(r, { by }));
  return { moved: results.filter(x => x.reportId).length, needsInfo: results.filter(x => !x.reportId).length, results };
}

/** Keeps moved requests in step with their builder report (cron). */
export async function syncMoved(): Promise<number> {
  let changed = 0;
  for (const r of await repo.listInBuilder()) {
    const rep = await builderRepo.findReport(r.builderReportId!);
    let patch: Parameters<typeof repo.updateRequest>[1] | null = null;
    if (!rep || rep.status === "cancelled") patch = { status: "failed", statusNote: "The CMA was cancelled in the CMA Builder." };
    else if (rep.status === "failed") patch = { status: "failed", statusNote: rep.errorMessage ?? "The CMA Builder couldn't collect comparables." };
    else if (rep.status === "published" || rep.status === "superseded") {
      const range = rep.content.recommendedLow && rep.content.recommendedHigh ? { low: rep.content.recommendedLow, high: rep.content.recommendedHigh } : rep.analysis?.valueRange;
      patch = {
        status: "ready", statusNote: "Published in the CMA Builder. Open the listing's CMA for the report.",
        valueLow: range?.low ?? null, valueHigh: range?.high ?? null,
        recommendedListPrice: rep.content.recommendedListPrice ?? rep.override?.value ?? rep.analysis?.estimatedValue ?? null,
        completedAt: rep.publishedAt ?? new Date(),
      };
    } else if (rep.status === "ready_for_review" || rep.status === "draft") {
      const note = "Comparables collected. Review and publish it in the CMA Builder.";
      if (r.statusNote !== note) patch = { statusNote: note };
    }
    if (!patch) continue;
    await repo.updateRequest(r.id, patch);
    changed++;
  }
  return changed;
}
