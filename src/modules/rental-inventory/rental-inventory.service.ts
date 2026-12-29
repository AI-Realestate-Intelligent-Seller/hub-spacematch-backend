// Rental availability rules (was convex/rentalInventory.ts + rentalInventoryFetch.ts).
// Admins, ops and agents add building websites to one shared list (brokers and guests only view it).
// The person who added a building, or admins/ops, can edit or remove it.
// Buildings with a reviewed connector are read through Firecrawl: hourly by cron ("rental-availability"),
// right after they are added, and from the page's Refresh button (at most every MANUAL_REFRESH_MS).
import { config } from "../../config/index.js";
import { FirecrawlError, firecrawlConfigured, scrape } from "../../integrations/firecrawl/firecrawl.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { cleanWebsite, connectorFor, MANUAL_REFRESH_MS, MAX_BUILDINGS, STALE_AFTER_MS, WORK_TIMEOUT_MS, websiteKey } from "./rental-inventory.defs.js";
import type { RentalSourceRow } from "./rental-inventory.model.js";
import { parseNema } from "./rental-inventory.parser.js";
import * as repo from "./rental-inventory.repository.js";
import type { SourceInput } from "./rental-inventory.validation.js";
import { can } from "../../shared/permissions.js";

const isStaff = (u: AuthUser) => can(u, "rentals.manage");
const canAdd = (u: AuthUser) => isStaff(u) || u.role === "agent";
const canEdit = (u: AuthUser, row: RentalSourceRow) => canAdd(u) && (isStaff(u) || row.addedByUserId === u.id);
const ms = (d: Date | null) => d?.getTime() ?? null;

function toView(u: AuthUser, row: RentalSourceRow) {
  const connector = connectorFor(row.website);
  return {
    _id: row.id,
    name: row.name,
    neighborhood: row.neighborhood,
    website: row.website,
    units: row.units,
    checkedAt: ms(row.checkedAt),
    attemptAt: ms(row.attemptAt),
    running: row.running,
    error: row.error,
    failedAt: ms(row.failedAt),
    checkable: !!connector,
    canEdit: canEdit(u, row),
    officialUrl: connector?.url ?? row.website,
    addedByName: row.addedByName,
  };
}

export async function list(u: AuthUser) {
  const rows = await repo.listSources();
  return {
    canAdd: canAdd(u),
    firecrawl: firecrawlConfigured(),
    limits: { manualRefreshMs: MANUAL_REFRESH_MS, staleAfterMs: STALE_AFTER_MS, workTimeoutMs: WORK_TIMEOUT_MS },
    sources: rows.map(r => toView(u, r)),
  };
}

function clean(input: SourceInput) {
  const website = cleanWebsite(input.website);
  if (!website) throw badRequest("Enter the building's public HTTPS website or availability page.");
  return { name: input.name, neighborhood: input.neighborhood, website, websiteKey: websiteKey(website) };
}

async function ensureUnique(key: string, except?: string) {
  const existing = await repo.findByKey(key);
  if (existing && existing.id !== except) throw conflict(`${existing.name} already uses this website.`);
}

export async function add(u: AuthUser, input: SourceInput) {
  if (!canAdd(u)) throw forbidden("Only agents and the office can add building websites.");
  const meta = clean(input);
  await ensureUnique(meta.websiteKey);
  if ((await repo.countSources()) >= MAX_BUILDINGS) throw conflict("This list has reached its building limit.");
  const row = await repo.insertSource({ ...meta, addedByUserId: u.id, addedByEmail: u.email.toLowerCase(), addedByName: u.name || u.email });
  return toView(u, row);
}

async function editable(u: AuthUser, id: string, what: string) {
  const row = await repo.findSource(id);
  if (!row) throw notFound("That building isn't on the list anymore.");
  if (!canEdit(u, row)) throw forbidden(`You can't ${what} this building.`);
  return row;
}

export async function update(u: AuthUser, id: string, input: SourceInput) {
  const row = await editable(u, id, "edit");
  const meta = clean(input);
  await ensureUnique(meta.websiteKey, id);
  // Never attach an old snapshot to a different source.
  const changed = row.websiteKey !== meta.websiteKey;
  const next = await repo.updateSource(id, changed
    ? { ...meta, units: [], checkedAt: null, attemptAt: null, running: false, error: null, failedAt: null }
    : meta);
  return toView(u, next!);
}

export async function remove(u: AuthUser, id: string) {
  await editable(u, id, "remove");
  await repo.deleteSource(id);
  return { ok: true as const };
}

// ---------- Reading availability ----------

const BOT_WALL = /just a moment\.\.\.|verify you are (a )?human|attention required|cf-challenge|access denied/i;

/** One Firecrawl read of the connector's fixed page (never the address an agent typed). */
async function readUnits(website: string) {
  const connector = connectorFor(website);
  if (!connector) throw new Error("No connector");
  const page = await scrape(connector.url, { proxy: config.firecrawl.proxy, onlyMainContent: false, timeoutMs: 60_000 });
  if (BOT_WALL.test(page.rawHtml.slice(0, 4000)) && !page.rawHtml.includes("availabilities-list__item")) {
    throw new ReadProblem("The building website showed a bot check.");
  }
  return { units: parseNema(page.rawHtml), credits: page.creditsUsed };
}

class ReadProblem extends Error {}

/** Reads one building if no read is running and the last one began before `minGapMs` ago. */
async function check(row: RentalSourceRow, minGapMs: number): Promise<"checked" | "failed" | "skipped"> {
  if (!connectorFor(row.website) || !firecrawlConfigured()) return "skipped";
  const now = new Date();
  const attemptAt = await repo.claimRead(row.id, now, new Date(now.getTime() - minGapMs), new Date(now.getTime() - WORK_TIMEOUT_MS));
  if (!attemptAt) return "skipped";
  try {
    const { units, credits } = await readUnits(row.website);
    await repo.finishRead(row.id, attemptAt, { units, checkedAt: new Date(), error: null, failedAt: null });
    logger.info("rental availability: read", { building: row.name, units: units.length, credits });
    return "checked";
  } catch (e) {
    const message = e instanceof ReadProblem ? e.message
      : e instanceof FirecrawlError ? `Couldn't reach the building website (${e.message})`
        : "Couldn't verify the unit details on the building website.";
    await repo.finishRead(row.id, attemptAt, { error: message, failedAt: new Date() });
    logger.warn("rental availability: read failed", { building: row.name, error: e instanceof Error ? e.message : String(e) });
    return "failed";
  }
}

/** The page's Refresh button: reads every connected building not read in the last MANUAL_REFRESH_MS. */
export async function refresh(u: AuthUser) {
  if (!canAdd(u)) throw forbidden("Only agents and the office can refresh availability.");
  if (!firecrawlConfigured()) throw badRequest("Availability checks aren't set up yet (Firecrawl key missing).");
  const rows = (await repo.listSources()).filter(r => connectorFor(r.website));
  const results = await Promise.all(rows.map(r => check(r, MANUAL_REFRESH_MS)));
  return { checked: results.filter(r => r === "checked").length, failed: results.filter(r => r === "failed").length, skipped: results.filter(r => r === "skipped").length };
}

/** Right after a building is added or its website changes: read just that one. */
export async function checkOne(u: AuthUser, id: string) {
  const row = await editable(u, id, "check");
  const result = await check(row, MANUAL_REFRESH_MS);
  return { result, source: toView(u, (await repo.findSource(id)) ?? row) };
}

/** Cron "rental-availability" (hourly): reads every connected building. */
export async function refreshAll() {
  if (!firecrawlConfigured()) return { skipped: "FIRECRAWL_API_KEY is not set" };
  const rows = (await repo.listSources()).filter(r => connectorFor(r.website));
  // Ten minutes' gap: a manual refresh just before the cron doesn't cost a second read.
  const results = await Promise.all(rows.map(r => check(r, 10 * 60_000)));
  return { buildings: rows.length, checked: results.filter(r => r === "checked").length, failed: results.filter(r => r === "failed").length };
}
