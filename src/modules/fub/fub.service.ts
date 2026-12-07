// Follow Up Boss for agents who also run their own FUB (Angel Zhang's idea, approved by Michael 2026-11-02;
// was convex/fub.ts). The agent pastes their FUB API key in Settings; every Hub lead routed to them (form
// leads, open house sign-ins, mailer QR replies, Why SpaceMatch, pricing reviews) is then copied into their
// FUB as a new-lead event. Lofty stays the team CRM and is untouched.
import { eq, sql } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { FubError, type FubEvent, identity, sendEvent } from "../../integrations/followupboss/fub.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, notFound } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { open, seal } from "../../utils/secret-box.js";
import { formById, formTitleOf } from "../forms/form-catalog.js";
import { formSubmissions } from "../forms/form.model.js";
import { enqueue } from "../jobs/job.service.js";
import { fubConnections, fubPushes, type FubConnection } from "./fub.model.js";

const PURPOSE = "fub-api-key";
export const JOB_FUB_PUSH = "fub.pushLead";
const emailOf = (u: AuthUser) => u.email.toLowerCase();

async function connectionOf(email: string) {
  const [row] = await getOrm().select().from(fubConnections).where(eq(fubConnections.email, email.toLowerCase())).limit(1);
  return row ?? null;
}

/** What the Settings card shows. Never the key itself. */
function view(c: FubConnection) {
  return {
    enabled: c.enabled,
    keyHint: c.keyHint,
    accountLabel: c.accountLabel,
    connectedAt: c.connectedAt,
    pushedCount: c.pushedCount,
    lastPushAt: c.lastPushAt,
    lastError: c.lastError,
    lastErrorAt: c.lastErrorAt,
  };
}

export async function mine(actor: AuthUser) {
  const c = await connectionOf(emailOf(actor));
  return { connection: c ? view(c) : null };
}

/** Checks the key with FUB (GET /identity) and saves it encrypted. Re-connecting replaces the old key. */
export async function connect(actor: AuthUser, rawKey: string) {
  if (actor.role === "guest") throw badRequest("Guests can't connect Follow Up Boss.");
  const key = rawKey.trim();
  if (key.length < 20 || /\s/.test(key)) {
    throw badRequest("That doesn't look like a Follow Up Boss API key. It's a long code from Follow Up Boss → Admin → API.");
  }
  let who;
  try {
    who = await identity(key);
  } catch (e) {
    if (e instanceof FubError) throw badRequest(e.message);
    throw badRequest("Couldn't reach Follow Up Boss. Try again in a minute.");
  }
  const name = who.user?.name || [who.user?.firstName, who.user?.lastName].filter(Boolean).join(" ");
  const accountLabel = [name, who.account?.name ?? who.account?.domain].filter(Boolean).join(" · ").slice(0, 120) || "Follow Up Boss";
  const values = {
    userId: actor.id,
    apiKey: seal(key, PURPOSE),
    keyHint: `••••${key.slice(-4)}`,
    accountLabel,
    enabled: true,
    connectedAt: new Date(),
    lastError: null,
    lastErrorAt: null,
  };
  const [row] = await getOrm()
    .insert(fubConnections)
    .values({ id: newId(), email: emailOf(actor), ...values })
    .onConflictDoUpdate({ target: fubConnections.email, set: values })
    .returning();
  return { connection: view(row!) };
}

export async function setEnabled(actor: AuthUser, enabled: boolean) {
  const [row] = await getOrm().update(fubConnections).set({ enabled }).where(eq(fubConnections.email, emailOf(actor))).returning();
  if (!row) throw notFound("Connect Follow Up Boss first.");
  return { connection: view(row) };
}

export async function disconnect(actor: AuthUser) {
  await getOrm().delete(fubConnections).where(eq(fubConnections.email, emailOf(actor)));
  return { ok: true };
}

// ---------- Copying Hub leads ----------

/** Called after a form submission is saved (job "forms.received"): queues the copy if the agent connected FUB. */
export async function queueLeadCopy(submissionId: string) {
  const [s] = await getOrm()
    .select({ agentEmail: formSubmissions.agentEmail, isLead: formSubmissions.isLead, audience: formSubmissions.audience })
    .from(formSubmissions).where(eq(formSubmissions.id, submissionId)).limit(1);
  if (!s?.isLead || s.audience !== "client" || !s.agentEmail) return;
  const c = await connectionOf(s.agentEmail);
  if (!c?.enabled) return;
  await enqueue(JOB_FUB_PUSH, { submissionId });
}

function eventType(formId: string, group?: string): FubEvent["type"] {
  if (formId === "open-house-signin") return "Visited Open House";
  if (group === "Seller" || /mailer|pricing/.test(formId)) return "Seller Inquiry";
  if (group === "Buyer") return "Property Search";
  return "General Inquiry";
}

/** The FUB event for one Hub lead: contact, tags, the property, and every answer in the description. */
export function leadEvent(s: typeof formSubmissions.$inferSelect): FubEvent | null {
  if (!s.contactEmail && !s.contactPhone) return null;
  const def = formById(s.formId);
  const title = formTitleOf(s.formId);
  const pairs = def ? def.fields.map(f => [f.label, s.answers[f.id]] as const) : Object.entries(s.answers);
  const lines = pairs.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
  const [firstName, ...rest] = s.contactName.trim().split(/\s+/);
  const tags = ["SpaceMatch Hub", title, s.formId === "open-house-signin" ? s.propertyAddress ?? "" : ""]
    .filter(Boolean)
    .map(t => t.slice(0, 50));
  return {
    source: "SpaceMatch Hub",
    system: "SpaceMatch Hub",
    type: eventType(s.formId, def?.group),
    message: `${title} via SpaceMatch Hub`,
    description: lines.join("\n").slice(0, 3000),
    person: {
      firstName: firstName || "Unknown",
      ...(rest.length ? { lastName: rest.join(" ") } : {}),
      emails: s.contactEmail ? [{ value: s.contactEmail }] : [],
      phones: s.contactPhone ? [{ value: s.contactPhone }] : [],
      tags,
    },
    ...(s.propertyAddress ? { property: { street: s.propertyAddress } } : {}),
  };
}

/** Job "fub.pushLead": sends one Hub lead to the agent's FUB, once. */
export async function pushLead(submissionId: string) {
  const db = getOrm();
  const [s] = await db.select().from(formSubmissions).where(eq(formSubmissions.id, submissionId)).limit(1);
  if (!s?.agentEmail || s.contactEmail?.endsWith("@example.com")) return; // e2e test leads never leave the Hub
  const c = await connectionOf(s.agentEmail);
  if (!c?.enabled) return;
  const event = leadEvent(s);
  if (!event) return;

  // Claim it: a lead already sent (or being sent right now) is skipped, so a retried job never doubles it.
  // A failed try, or a send that died midway (still "sending" after 5 minutes), can be claimed again.
  const [claimed] = await db.insert(fubPushes).values({ submissionId, agentEmail: c.email, status: "sending" })
    .onConflictDoUpdate({ target: fubPushes.submissionId, set: { status: "sending", error: null }, setWhere: sql`${fubPushes.status} = 'failed' or (${fubPushes.status} = 'sending' and ${fubPushes.updatedAt} < now() - interval '5 minutes')` })
    .returning();
  if (!claimed) return;

  try {
    await sendEvent(open(c.apiKey, PURPOSE), event);
  } catch (e) {
    const error = String(e instanceof Error ? e.message : e).slice(0, 300);
    await db.update(fubPushes).set({ status: "failed", error }).where(eq(fubPushes.submissionId, submissionId));
    await db.update(fubConnections).set({ lastError: error, lastErrorAt: new Date() }).where(eq(fubConnections.id, c.id));
    // A rejected key won't fix itself: show it in Settings and stop. Anything else: let the job retry.
    if (e instanceof FubError && e.isAuth) return;
    throw e;
  }
  await db.update(fubPushes).set({ status: "sent", error: null }).where(eq(fubPushes.submissionId, submissionId));
  await db.update(fubConnections)
    .set({ pushedCount: sql`${fubConnections.pushedCount} + 1`, lastPushAt: new Date(), lastError: null, lastErrorAt: null })
    .where(eq(fubConnections.id, c.id));
}
