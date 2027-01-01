// Daily hot sheet: yesterday's MLS changes in the areas an agent works, and which of their Lofty buyers fit.
// The listings come from MLS Grid (the licensed MRED feed), with the token saved in Admin › Settings › MRED MLS.
// Until it's connected the page says so and shows nothing made up.
import { changedListings, type MlsRecord } from "../../integrations/mls-grid/mls-grid.client.js";
import { chicagoDay, chicagoMidnight, chicagoParts } from "../../shared/chicago.js";
import { isIllinoisZip } from "../../shared/market-defs.js";
import type { AuthUser } from "../../types/auth.js";
import { conflict, forbidden } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { snapshotOf, whose } from "../daily-clients/daily-client.service.js";
import { allPickedAreas, areasOf } from "../market-me/market-me.service.js";
import { draftOneHome } from "../mailers/one-home.service.js";
import { mlsToken } from "../mred/mred.service.js";
import { buyerText, eventsOf, fitsBuyer, type HotRow, NEEDED_FIELDS, rowsFor } from "./hot-sheet.defs.js";
import * as repo from "./hot-sheet.repository.js";

const DAY = 86_400_000;
const BUDGET_MS = 240_000;

const dayBefore = (day: string, n = 1) => new Date(Date.parse(`${day}T12:00:00Z`) - n * DAY).toISOString().slice(0, 10);

// ---------- Page ----------

export async function mine(actor: AuthUser, agentEmail?: string) {
  const { agent, agents } = await whose(actor, agentEmail);
  const connected = !!(await mlsToken());
  if (!agent) return { connected, agentName: null, agentEmail: null, agents, areas: [], sheet: null, buyers: null };
  const today = chicagoDay();
  const [areas, sheet, clients] = await Promise.all([areasOf(agent.email), repo.latest(today), snapshotOf(agent.email)]);
  const rows = rowsFor(sheet?.rows ?? [], areas);
  return {
    connected, agentName: agent.name, agentEmail: agent.email, agents, areas,
    sheet: sheet
      ? {
          day: sheet.day, stale: sheet.day !== today, covers: chicagoDay(sheet.windowStart.getTime()),
          waitingFor: areas.filter(a => isIllinoisZip(a) && !sheet.zips.includes(a)), // a ZIP picked after this pull
          rows: rows.map(r => ({ ...r, buyers: clients.buyers.filter(b => fitsBuyer(b, r)).map(b => ({ leadId: b.leadId, name: b.name, text: buyerText(b, r) })) })),
        }
      : null,
    buyers: { day: clients.day, stale: clients.stale, error: clients.error, stats: clients.stats },
  };
}

/** A draft postcard to the owner of a home that came off the market. Nothing is mailed or charged here. */
export async function postcard(actor: AuthUser, a: { day: string; key: string; city: string; state: string; zip: string; agentEmail?: string }) {
  const { agent } = await whose(actor, a.agentEmail);
  if (!agent) throw forbidden("Pick an agent first.");
  const [areas, sheet] = await Promise.all([areasOf(agent.email), repo.latest(a.day)]);
  const row = sheet?.day === a.day ? rowsFor(sheet.rows, areas).find(r => r.key === a.key && r.kind === "off") : undefined;
  if (!row) throw conflict("This home is no longer on the hot sheet. Reload the page and try again.");
  return draftOneHome(actor, agent, { street: row.street, city: row.city ?? a.city, state: row.state ?? a.state, zip: row.zip ?? a.zip });
}

// ---------- The morning pull ----------

/** Records → rows. Throws if the feed never sends a field the rules need, instead of saving an empty-looking sheet. */
export async function collect(pages: AsyncIterable<MlsRecord[]>, window: { start: number; end: number }, zips: string[], deadline = Number.POSITIVE_INFINITY): Promise<HotRow[]> {
  const wanted = new Set(zips);
  const missing = new Set<string>(NEEDED_FIELDS);
  const rows = new Map<string, HotRow>();
  let records = 0;
  for await (const page of pages) {
    if (Date.now() > deadline) throw new Error("The MLS pull took too long");
    for (const r of page) {
      records++;
      for (const f of missing) if (r[f] !== undefined && r[f] !== null) missing.delete(f);
      for (const e of eventsOf(r, window, wanted)) rows.set(e.key, e);
    }
  }
  if (!records) throw new Error("The MLS feed sent no listings");
  if (missing.size) throw new Error(`The MLS feed has no ${[...missing].join(", ")}`);
  return [...rows.values()].sort((a, b) => a.street.localeCompare(b.street));
}

/** Cron: yesterday, midnight to midnight in Chicago. Saved whole or not at all; a failed try is repeated until noon. */
export async function pull(now = Date.now(), source?: (since: Date) => AsyncIterable<MlsRecord[]>) {
  const token = await mlsToken();
  if (!token) return { skipped: "MRED isn't connected (Admin › Settings › MRED MLS)" };
  const read = source ?? ((since: Date) => changedListings(since, token));
  if (chicagoParts(now).hh < 6) return { skipped: "before 6am in Chicago" };
  const day = chicagoDay(now);
  if ((await repo.latest(day))?.day === day) return { skipped: "today's sheet is saved" };
  const window = { start: chicagoMidnight(dayBefore(day)), end: chicagoMidnight(day) };
  try {
    const zips = (await allPickedAreas()).filter(isIllinoisZip);
    const rows = await collect(read(new Date(window.start)), window, zips, Date.now() + BUDGET_MS);
    await repo.save({ day, windowStart: new Date(window.start), windowEnd: new Date(window.end), zips, rows }, dayBefore(day, 29));
    return { day, rows: rows.length };
  } catch (e) {
    const error = String((e as Error)?.message ?? e).slice(0, 300);
    logger.warn("hot sheet pull failed", { day, error });
    return { day, error };
  }
}
