// All database queries for mailers (campaigns, homes with their QR codes, the agent's copy address).
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import { type AgentMailAddress, agentMailAddresses, type MailCampaign, mailCampaigns, type MailHousehold, mailHouseholds } from "./mailer.model.js";

const CODE_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O/1/I
export const newCode = () => Array.from(randomBytes(6), b => CODE_CHARS[b % CODE_CHARS.length]).join("");

type CampaignInsert = Omit<typeof mailCampaigns.$inferInsert, "id">;
type CampaignPatch = Partial<Omit<MailCampaign, "id" | "createdAt" | "updatedAt">>;
export type HomeInput = Pick<MailHousehold, "nameLine" | "who" | "mailAddr" | "mailCity" | "mailState" | "mailZip" | "propAddr" | "propShort"> & { stop?: number };

export async function insertCampaign(values: CampaignInsert): Promise<MailCampaign> {
  const [row] = await getOrm().insert(mailCampaigns).values({ id: newId(), ...values }).returning();
  return row!;
}

export async function getCampaign(id: string): Promise<MailCampaign | undefined> {
  const [row] = await getOrm().select().from(mailCampaigns).where(eq(mailCampaigns.id, id)).limit(1);
  return row;
}

export async function getCampaigns(ids: string[]): Promise<MailCampaign[]> {
  if (!ids.length) return [];
  const rows = await getOrm().select().from(mailCampaigns).where(inArray(mailCampaigns.id, ids));
  return ids.map(id => rows.find(r => r.id === id)).filter((r): r is MailCampaign => !!r);
}

export async function updateCampaign(id: string, patch: CampaignPatch): Promise<void> {
  await getOrm().update(mailCampaigns).set({ ...patch, updatedAt: new Date() }).where(eq(mailCampaigns.id, id));
}

/** Adds homes with fresh QR codes (a rare code clash is retried with new codes). Returns how many were added. */
export async function addHomes(campaignId: string, homes: HomeInput[]): Promise<number> {
  for (let i = 0; i < homes.length; i += 500) {
    const chunk = homes.slice(i, i + 500);
    for (let attempt = 0; ; attempt++) {
      try {
        await getOrm()
          .insert(mailHouseholds)
          .values(chunk.map(h => ({ id: newId(), campaignId, code: newCode(), ...h })));
        break;
      } catch (e) {
        if (attempt >= 3 || !/mail_households_code_idx|duplicate key/i.test(String(e))) throw e;
      }
    }
  }
  await getOrm().update(mailCampaigns).set({ households: sql`${mailCampaigns.households} + ${homes.length}` }).where(eq(mailCampaigns.id, campaignId));
  return homes.length;
}

export async function homesOf(campaignId: string): Promise<MailHousehold[]> {
  return getOrm().select().from(mailHouseholds).where(eq(mailHouseholds.campaignId, campaignId)).orderBy(asc(mailHouseholds.code));
}

/** Homes Lob hasn't taken or refused yet. */
export async function pendingHomes(campaignId: string, limit: number): Promise<{ rows: MailHousehold[]; remaining: number }> {
  const where = and(eq(mailHouseholds.campaignId, campaignId), isNull(mailHouseholds.lobId), isNull(mailHouseholds.lobError));
  const [rows, [count]] = await Promise.all([
    getOrm().select().from(mailHouseholds).where(where).orderBy(asc(mailHouseholds.code)).limit(limit),
    getOrm().select({ n: sql<number>`count(*)::int` }).from(mailHouseholds).where(where),
  ]);
  return { rows, remaining: count?.n ?? 0 };
}

export async function firstHome(campaignId: string, sent = false): Promise<MailHousehold | undefined> {
  const where = sent ? and(eq(mailHouseholds.campaignId, campaignId), sql`${mailHouseholds.lobId} is not null`) : eq(mailHouseholds.campaignId, campaignId);
  const [row] = await getOrm().select().from(mailHouseholds).where(where).orderBy(asc(mailHouseholds.code)).limit(1);
  return row;
}

export async function setHomeResult(id: string, r: { lobId?: string; error?: string }): Promise<void> {
  await getOrm()
    .update(mailHouseholds)
    .set(r.lobId ? { lobId: r.lobId, lobError: null } : { lobError: (r.error ?? "Lob refused this card").slice(0, 300) })
    .where(eq(mailHouseholds.id, id));
}

/** A retry gives the cards Lob refused another try. */
export async function clearRefused(campaignId: string): Promise<void> {
  await getOrm()
    .update(mailHouseholds)
    .set({ lobError: null })
    .where(and(eq(mailHouseholds.campaignId, campaignId), isNull(mailHouseholds.lobId), sql`${mailHouseholds.lobError} is not null`));
}

export async function homeByCode(code: string): Promise<{ h: MailHousehold; c: MailCampaign } | null> {
  const [row] = await getOrm()
    .select({ h: mailHouseholds, c: mailCampaigns })
    .from(mailHouseholds)
    .innerJoin(mailCampaigns, eq(mailCampaigns.id, mailHouseholds.campaignId))
    .where(eq(mailHouseholds.code, code))
    .limit(1);
  return row ?? null;
}

export async function recordScan(h: MailHousehold): Promise<void> {
  const now = new Date();
  await getOrm().transaction(async tx => {
    // Lock campaign before household, the same order used by public replies.
    const [campaign] = await tx.select({ id: mailCampaigns.id }).from(mailCampaigns).where(eq(mailCampaigns.id, h.campaignId)).for("update");
    if (!campaign) return;
    const [current] = await tx.update(mailHouseholds)
      .set({ scans: sql`${mailHouseholds.scans} + 1`, firstScanAt: sql`coalesce(${mailHouseholds.firstScanAt}, ${now.toISOString()}::timestamptz)`, lastScanAt: now })
      .where(eq(mailHouseholds.id, h.id)).returning({ scans: mailHouseholds.scans });
    if (!current) return;
    await tx.update(mailCampaigns)
      .set({ scans: sql`${mailCampaigns.scans} + 1`, scannedHouseholds: sql`${mailCampaigns.scannedHouseholds} + ${current.scans === 1 ? 1 : 0}` })
      .where(eq(mailCampaigns.id, h.campaignId));
  });
}

/** Live cards sent this month from the office's Lob (Lob's free plan allows 500 a month). */
export async function liveCardsThisMonth(): Promise<number> {
  const [row] = await getOrm()
    .select({ n: sql<number>`coalesce(sum(${mailCampaigns.lobSent} + case when ${mailCampaigns.copyLobId} is not null then 1 else 0 end), 0)::int` })
    .from(mailCampaigns)
    .where(and(eq(mailCampaigns.lobMode, "live"), isNull(mailCampaigns.lobAccount), sql`${mailCampaigns.lobApprovedAt} >= date_trunc('month', now(), 'America/Chicago')`));
  return row?.n ?? 0;
}

export async function recentCampaignsOf(orderId: string): Promise<MailCampaign[]> {
  return getOrm().select().from(mailCampaigns).where(eq(mailCampaigns.orderId, orderId)).orderBy(desc(mailCampaigns.createdAt));
}

// ---------- The agent's copy address ----------

export async function getCopyAddress(email: string): Promise<AgentMailAddress | undefined> {
  const [row] = await getOrm().select().from(agentMailAddresses).where(eq(agentMailAddresses.email, email.toLowerCase())).limit(1);
  return row;
}

export async function saveCopyAddress(values: Omit<AgentMailAddress, "updatedAt">): Promise<void> {
  await getOrm()
    .insert(agentMailAddresses)
    .values(values)
    .onConflictDoUpdate({ target: agentMailAddresses.email, set: { ...values, updatedAt: new Date() } });
}
