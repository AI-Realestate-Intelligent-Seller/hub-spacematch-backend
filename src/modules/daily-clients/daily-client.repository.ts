// All database queries for daily clients. Only daily-client.service.ts calls this file.
import { and, eq, sql } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { type ClientSnapshot, pickPastClients, type Touches } from "./daily-client.defs.js";
import { type DailyClientSnapshotRow, dailyClientSnapshots as snapshots, dailyClientTouches as touches } from "./daily-client.model.js";

export async function find(email: string): Promise<DailyClientSnapshotRow | undefined> {
  return (await getOrm().select().from(snapshots).where(eq(snapshots.agentEmail, email)).limit(1))[0];
}

/** When each agent last worked, was last tried and for which day (without the client data). */
export const listStates = () =>
  getOrm().select({ agentEmail: snapshots.agentEmail, day: snapshots.day, attemptedAt: snapshots.attemptedAt }).from(snapshots);

export async function saveError(agent: { email: string; name: string }, error: string): Promise<void> {
  const set = { agentName: agent.name, error, attemptedAt: new Date() };
  await getOrm().insert(snapshots).values({ agentEmail: agent.email, ...set }).onConflictDoUpdate({ target: snapshots.agentEmail, set });
}

/** Saves the day and its 3 picks. Runs for the same day keep the first picks, so the list never changes under an agent. */
export async function saveDay(agent: { email: string; name: string }, loftyUserId: number, day: string, data: ClientSnapshot): Promise<void> {
  await getOrm().transaction(async tx => {
    await tx.insert(snapshots).values({ agentEmail: agent.email, agentName: agent.name }).onConflictDoNothing();
    const [old] = await tx.select().from(snapshots).where(eq(snapshots.agentEmail, agent.email)).for("update");
    let picks = old?.day === day ? old.picks : null;
    if (!picks) {
      const rows = await tx.select().from(touches).where(eq(touches.agentEmail, agent.email));
      const history: Touches = Object.fromEntries(rows.map(t => [t.leadId, { lastDoneAt: t.lastDoneAt?.getTime(), lastShownAt: t.lastShownAt?.getTime() }]));
      picks = pickPastClients(data.pastClients, day, history);
      if (picks.length) {
        await tx.insert(touches).values(picks.map(p => ({ agentEmail: agent.email, leadId: p.leadId, lastShownAt: new Date() })))
          .onConflictDoUpdate({ target: [touches.agentEmail, touches.leadId], set: { lastShownAt: sql`excluded.last_shown_at` } });
      }
    }
    await tx.update(snapshots)
      .set({ agentName: agent.name, loftyUserId, day, data, picks, error: null, updatedAt: new Date(), attemptedAt: new Date() })
      .where(eq(snapshots.agentEmail, agent.email));
  });
}

export async function doneOn(email: string, day: string): Promise<Set<string>> {
  const rows = await getOrm().select({ leadId: touches.leadId }).from(touches).where(and(eq(touches.agentEmail, email), eq(touches.lastDoneDay, day)));
  return new Set(rows.map(r => r.leadId));
}

export async function setDone(email: string, leadId: string, day: string | null): Promise<void> {
  const set = { lastDoneAt: day ? new Date() : null, lastDoneDay: day };
  await getOrm().insert(touches).values({ agentEmail: email, leadId, ...set }).onConflictDoUpdate({ target: [touches.agentEmail, touches.leadId], set });
}
