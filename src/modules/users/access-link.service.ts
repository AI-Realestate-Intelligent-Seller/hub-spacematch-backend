// Invite and password links: replaces temporary passwords.
//  - Staff invite someone (Invitations, Team roster "Add agent"): we email a one-time link to /join/<token>.
//  - Staff "reset" a login (Agent logins, restoring a former member): same link, purpose "reset".
//  - The person opens the link, chooses a password (twice) and is signed in; a new account is created
//    on the spot when they don't have one yet (role from the invitation, email already confirmed).
// Only the SHA-256 of a token is stored; a link works once and a newer link replaces older ones.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { hubLink } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { type AccessLinkPurpose, accessLinkEmail } from "../../integrations/email/templates/access-link.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../../utils/http-error.js";
import { checkEmailDomain } from "../settings/login-domains.service.js";
import { sendWelcome } from "./user.service.js";
import { logger } from "../../utils/logger.js";
import { getAuth } from "../auth/auth.js";
import { accounts } from "../auth/auth.model.js";
import type { InvitationRow } from "./user.model.js";
import * as repo from "./user.repository.js";
import { canManageRole } from "../../shared/permissions.js";

const TTL: Record<AccessLinkPurpose, { ms: number; label: string }> = {
  invite: { ms: 7 * 24 * 3600e3, label: "7 days" },
  reset: { ms: 24 * 3600e3, label: "24 hours" },
};
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export async function hasPassword(userId: string): Promise<boolean> {
  const rows = await getOrm().select({ id: accounts.id }).from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential"))).limit(1);
  return rows.length > 0;
}

export type LinkSent = {
  emailSent: boolean;
  /** Only when the email did not go out (mail not configured or failed), so staff can share it another way. */
  link: string | null;
  emailError: string | null;
  expiresAt: string;
};

/** Create a link for this email (ending older ones) and email it. */
export async function sendAccessLink(o: { email: string; purpose: AccessLinkPurpose; by: AuthUser; name?: string | null }): Promise<LinkSent> {
  const email = o.email.trim().toLowerCase();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + TTL[o.purpose].ms);
  await repo.expireAccessLinks(email);
  await repo.insertAccessLink({ id: randomUUID(), email, purpose: o.purpose, tokenHash: hash(token), expiresAt, createdBy: o.by.email.toLowerCase() });
  const url = hubLink(`/join/${token}`);
  const result = await sendMail(accessLinkEmail({ to: email, purpose: o.purpose, url, name: o.name, invitedBy: o.by.name, expiresIn: TTL[o.purpose].label }));
  if (result.status !== "sent") logger.warn("access link email not sent", { purpose: o.purpose, status: result.status });
  return {
    emailSent: result.status === "sent",
    link: result.status === "sent" ? null : url,
    emailError: result.status === "failed" ? result.error : null,
    expiresAt: expiresAt.toISOString(),
  };
}

// ---------- Admin: invitations ----------

/** Invite someone to the Hub by email (Invitations page). */
export async function invite(
  actor: AuthUser,
  input: { email: string; role: repo.Role; name?: string; note?: string; brokerId?: string },
): Promise<InvitationRow & LinkSent> {
  const email = input.email.trim().toLowerCase();
  const domain = await checkEmailDomain(email); // Settings › Login domains
  if (!domain.ok) throw badRequest(domain.message);
  if (!canManageRole(actor, input.role)) throw forbidden("Only admins can invite someone with this role.");
  const existing = await repo.findUserByEmail(email);
  if (existing?.status === "removed") throw badRequest(`${existing.name} was removed. Restore them on Team roster instead.`);
  if (existing && (await hasPassword(existing.id))) {
    throw conflict(`${existing.name} already has a Hub account. Use Agent logins to send them a new password link.`);
  }
  // Brokers only invite agents, always under themselves; admins may name a broker for an agent.
  if (actor.role === "broker" && (input.role !== "agent" || input.brokerId !== actor.id)) throw forbidden("Brokers can only invite agents to their brokerage.");
  if (input.brokerId) {
    if (input.role !== "agent") throw badRequest("Only agents join under a broker.");
    const broker = await repo.findUserById(input.brokerId);
    if (!broker || broker.role !== "broker" || broker.status !== "active") throw badRequest("Pick a broker from the list.");
  }
  const row = await repo.upsertInvitation({
    email, role: input.role, invitedBy: actor.email, name: input.name?.trim() || undefined, note: input.note, brokerId: input.brokerId ?? null,
  });
  const sent = await sendAccessLink({ email, purpose: "invite", by: actor, name: input.name ?? existing?.name });
  return { ...row, ...sent };
}

/** Send the invitation email again (new link; the old one stops working). */
export async function resendInvitation(actor: AuthUser, email: string): Promise<LinkSent> {
  const row = (await repo.listInvitations()).find(i => i.email === email.toLowerCase());
  if (!row || row.revokedAt) throw notFound("Invitation not found.");
  if (row.acceptedAt) throw conflict("They already joined the Hub.");
  if (!canManageRole(actor, row.role)) throw forbidden("Only admins can invite someone with this role.");
  return sendAccessLink({ email: row.email, purpose: "invite", by: actor, name: row.name });
}

// ---------- Public: the /join/<token> page ----------

async function openLink(token: string) {
  if (!/^[\w-]{20,100}$/.test(token)) throw notFound("This link isn't valid. Ask your SpaceMatch admin for a new one.");
  const link = await repo.findAccessLinkByHash(hash(token));
  if (!link) throw notFound("This link isn't valid. Ask your SpaceMatch admin for a new one.");
  if (link.usedAt) throw conflict("This link was already used. Sign in, or tap Forgot password on the sign-in page.");
  if (link.expiresAt.getTime() < Date.now()) throw conflict("This link has expired. Ask your SpaceMatch admin to send a new one.");
  return link;
}

/** GET /invites/:token: who the link is for, so the page can greet them. */
export async function checkLink(token: string) {
  const link = await openLink(token);
  const [user, invitation] = await Promise.all([repo.findUserByEmail(link.email), repo.findOpenInvitation(link.email)]);
  if (user?.status === "removed") throw forbidden("This account has been removed. Contact a SpaceMatch admin.");
  return { email: link.email, name: user?.name ?? invitation?.name ?? null, purpose: link.purpose, expiresAt: link.expiresAt.toISOString() };
}

/** POST /invites/:token { password }: set the password (creating the account if needed). The page then signs in. */
export async function acceptLink(token: string, password: string) {
  const link = await openLink(token);
  const ctx = await getAuth().$context;
  let user = await repo.findUserByEmail(link.email);
  if (user?.status === "removed") throw forbidden("This account has been removed. Contact a SpaceMatch admin.");
  if (!(await repo.useAccessLink(link.id))) throw conflict("This link was already used. Sign in, or tap Forgot password on the sign-in page.");

  if (!user) {
    // Same gate as sign-up (Better Auth's user.create hooks: allowed domain, role from the invitation).
    const invitation = await repo.findOpenInvitation(link.email);
    const name = invitation?.name?.trim() || link.email.split("@")[0]!;
    const created = await ctx.internalAdapter.createUser({ email: link.email, name, emailVerified: true }, { method: "admin" });
    user = (await repo.findUserById(created.id))!;
  }
  const passwordHash = await ctx.password.hash(password);
  const firstPassword = !(await hasPassword(user.id));
  if (!firstPassword) {
    await ctx.internalAdapter.updatePassword(user.id, passwordHash);
    await repo.deleteSessionsForUser(user.id); // sessions from the old password end
  } else {
    await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: passwordHash });
  }
  if (!user.emailVerified) await repo.setEmailVerified(user.email);
  await repo.markInvitationAccepted(user.email);
  logger.info("access link used", { purpose: link.purpose, userId: user.id });
  // Finished joining (first password): welcome email, once.
  if (firstPassword) await sendWelcome(user.id);
  return { email: user.email };
}
