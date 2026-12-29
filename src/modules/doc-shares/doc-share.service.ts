// Send to client: store the browser-built PDFs, make one /d/<token> link, count the client's opens.
import { and, desc, eq, sql } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { objectSize, signedUploadUrl, signedViewUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { newId, randomString } from "../../utils/id.js";
import { findUserByEmail } from "../users/user.repository.js";
import { type DocShareRow, docShares } from "./doc-share.model.js";
import { can } from "../../shared/permissions.js";

/** Client-facing names (the internal "Appointment Deck" reads as "Listing Presentation"). */
export const DOC_KINDS: Record<string, string> = {
  pre: "Pre-Listing Package",
  appt: "Listing Presentation",
  full: "Full Listing Presentation",
  buyer: "Home Buyer's Guide",
  seller: "Home Seller's Guide",
};
export const MAX_DOCS = 5;
const MAX_PDF_BYTES = 40 * 1024 * 1024;
const TOKEN_LENGTH = 12;

const isStaff = (u: AuthUser) => can(u, "agents.act_for");
const uploadPrefix = (u: AuthUser) => `doc-shares/${u.id}/`;
const lower = (s: string) => s.trim().toLowerCase();

function requireStorage() {
  if (!config.storage.isConfigured) throw serviceUnavailable("File storage isn't set up, so documents can't be sent as a link yet. Download them instead.");
}

/** Upload links for the PDFs (the browser PUTs each file, then calls create with the keys). */
export async function uploads(actor: AuthUser, count: number) {
  requireStorage();
  return {
    items: await Promise.all(Array.from({ length: count }, async () => {
      const key = `${uploadPrefix(actor)}${newId()}.pdf`;
      return { key, uploadUrl: await signedUploadUrl(key, "application/pdf") };
    })),
  };
}

/** Whose name is on the PDFs: agents send as themselves; staff may send for the agent they picked. */
async function senderAgent(actor: AuthUser, picked?: { name: string; email: string; phone?: string | null }) {
  if (isStaff(actor) && picked && lower(picked.email) !== lower(actor.email)) {
    return { name: picked.name.trim(), email: lower(picked.email), phone: picked.phone?.trim() || null };
  }
  const me = await findUserByEmail(lower(actor.email));
  return { name: me?.name || actor.name, email: lower(actor.email), phone: picked?.phone?.trim() || me?.phone || null };
}

export async function create(actor: AuthUser, input: {
  agent?: { name: string; email: string; phone?: string | null };
  clientName: string;
  channel: "text" | "email" | "copy";
  docs: { kind: string; fileName: string; key: string }[];
}) {
  requireStorage();
  const prefix = uploadPrefix(actor);
  for (const d of input.docs) {
    if (!DOC_KINDS[d.kind]) throw badRequest("Unknown document.");
    if (!d.key.startsWith(prefix) || !d.key.endsWith(".pdf")) throw badRequest("That upload doesn't belong to you. Try again.");
    const size = await objectSize(d.key);
    if (!size) throw badRequest("A PDF didn't finish uploading. Try again.");
    if (size > MAX_PDF_BYTES) throw badRequest("A PDF is too big to send as a link. Download it instead.");
  }
  const agent = await senderAgent(actor, input.agent);
  const token = randomString(TOKEN_LENGTH);
  await getOrm().insert(docShares).values({
    id: newId(),
    token,
    agentName: agent.name,
    agentEmail: agent.email,
    agentPhone: agent.phone,
    createdByEmail: lower(actor.email),
    clientName: input.clientName.trim().slice(0, 60),
    channel: input.channel,
    docs: input.docs.map(d => ({ kind: d.kind, title: DOC_KINDS[d.kind]!, fileName: d.fileName.replace(/[\u0000-\u001f"]/g, " ").trim().slice(0, 120) || `${DOC_KINDS[d.kind]}.pdf`, key: d.key })),
  });
  return { token, path: `/d/${token}` };
}

/** Recent sends with their opens (agents: their own; staff: the agent they picked, else their own). */
export async function mine(actor: AuthUser, agentEmail?: string) {
  const email = isStaff(actor) && agentEmail ? lower(agentEmail) : lower(actor.email);
  const rows = await getOrm().select().from(docShares).where(eq(docShares.agentEmail, email)).orderBy(desc(docShares.createdAt)).limit(8);
  return {
    items: rows.map(r => ({
      token: r.token, path: `/d/${r.token}`, url: `${config.appUrl.replace(/\/+$/, "")}/d/${r.token}`, clientName: r.clientName, channel: r.channel, titles: r.docs.map(d => d.title),
      createdAt: r.createdAt, opens: r.opens, firstOpenedAt: r.firstOpenedAt, lastOpenedAt: r.lastOpenedAt,
    })),
  };
}

async function byToken(token: string): Promise<DocShareRow> {
  const t = token.trim();
  const [row] = t.length >= 8 && t.length <= 32 ? await getOrm().select().from(docShares).where(eq(docShares.token, t)).limit(1) : [];
  if (!row) throw notFound("This link isn't active. Ask your agent to send it again.");
  return row;
}

/** Public page: the agent and the PDFs (short-lived links, made fresh on each visit). */
export async function publicView(token: string) {
  const r = await byToken(token);
  return {
    clientFirst: r.clientName.split(/\s+/)[0] ?? "",
    agentName: r.agentName,
    agentPhone: r.agentPhone,
    agentEmail: r.agentEmail,
    sentAt: r.createdAt,
    docs: await Promise.all(r.docs.map(async d => ({ kind: d.kind, title: d.title, url: await signedViewUrl(d.key, 3600, d.fileName, "application/pdf") }))),
  };
}

/** Counted at most once per 10 minutes per link, so refreshes don't inflate it. */
export async function opened(token: string) {
  const r = await byToken(token);
  await getOrm()
    .update(docShares)
    .set({ opens: sql`${docShares.opens} + 1`, lastOpenedAt: new Date(), firstOpenedAt: sql`coalesce(${docShares.firstOpenedAt}, now())` })
    .where(and(eq(docShares.id, r.id), sql`(${docShares.lastOpenedAt} is null or ${docShares.lastOpenedAt} < now() - interval '10 minutes')`));
  return { ok: true };
}
