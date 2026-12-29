// Business rules for users: who may sign up, profile edits, admin changes to role/status.
import { config } from "../../config/index.js";
import { cleanLanguages } from "../../shared/languages.js";
import { deleteObject, putObject, reportObjectExists, signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import { invalidateAgentDraftExports } from "../cma-builder/cma-builder.repository.js";
import { checkEmailDomain, getLoginDomains } from "../settings/login-domains.service.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, HttpError, notFound } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import * as repo from "./user.repository.js";
import { endViewsOf } from "./view-as.service.js";
import type { InvitationRow, UserRow } from "./user.model.js";
import { canManageRole, permissionsFor } from "../../shared/permissions.js";

/** Fields any signed-in user may see about themselves (and admins about anyone). */
export function toPublicUser(u: UserRow) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    permissions: permissionsFor(u.role), // what the Hub and admin panel show them
    status: u.status,
    emailVerified: u.emailVerified,
    phone: u.phone,
    title: u.title,
    licenseNo: u.licenseNo,
    preferredLanguages: cleanLanguages(u.preferredLanguages),
    bio: u.bio,
    photoKey: u.photoKey,
    driveFolderId: u.driveFolderId,
    lastLoginAt: u.lastLoginAt,
    onboardedAt: u.onboardedAt,
    tourCompletedAt: u.tourCompletedAt,
    removedAt: u.removedAt,
    deletionRequestedAt: u.deletionRequestedAt,
    deletionReason: u.deletionReason,
    brokerId: u.brokerId,
    brokerStatus: u.brokerStatus,
    brokerageName: u.brokerageName,
    brokeragePhone: u.brokeragePhone,
    createdAt: u.createdAt,
  };
}
export type PublicUser = ReturnType<typeof toPublicUser>;

// ---------- Sign-up / sign-in rules (called from Better Auth hooks) ----------

export type SignupDecision = { allowed: true; role: repo.Role } | { allowed: false; reason: string };

/**
 * Who may create an account:
 *  - only emails at a domain admins allow (Settings › Login domains); everyone else is refused;
 *  - the role is "agent", unless an open invitation for that email gives another role (admin/ops/guest).
 * Invitations no longer let outside domains in: they only decide the role.
 */
export async function decideSignup(email: string): Promise<SignupDecision> {
  const normalized = email.trim().toLowerCase();
  const domain = await checkEmailDomain(normalized);
  if (!domain.ok) return { allowed: false, reason: domain.message };
  const invitation = await repo.findOpenInvitation(normalized);
  return { allowed: true, role: invitation?.role ?? "agent" };
}

export async function onUserCreated(email: string): Promise<void> {
  // Invited by (or for) a broker: they join under that broker straight away.
  const invitation = await repo.findOpenInvitation(email);
  if (invitation?.brokerId) {
    const [user, broker] = await Promise.all([repo.findUserByEmail(email), repo.findUserById(invitation.brokerId)]);
    if (user && broker?.role === "broker" && broker.status === "active" && user.role === "agent") {
      await repo.updateUser(user.id, { brokerId: broker.id, brokerStatus: "active", brokerageName: broker.brokerageName, brokeragePhone: broker.brokeragePhone });
    }
  }
  await repo.markInvitationAccepted(email);
}

/** An active broker, or a 400. */
export async function activeBroker(id: string) {
  const b = await repo.findUserById(id);
  if (!b || b.role !== "broker" || b.status !== "active") throw badRequest("Pick a broker from the list.");
  return b;
}

/** Active brokers, for the "your brokerage" pickers. */
export async function listBrokers() {
  return (await repo.listUsers({ role: "broker", status: "active" }))
    .map(b => ({ id: b.id, name: b.name, brokerageName: b.brokerageName, brokeragePhone: b.brokeragePhone }))
    .sort((a, b) => (a.brokerageName ?? a.name).localeCompare(b.brokerageName ?? b.name));
}

/** Agent: ask to join a broker (pending until they approve), or leave (null). */
export async function chooseBroker(actor: AuthUser, brokerId: string | null): Promise<PublicUser> {
  const me = await repo.findUserById(actor.id);
  if (!me) throw notFound("Your account was not found.");
  if (me.role !== "agent") throw badRequest("Only agents can join a brokerage.");
  if (brokerId === null) return toPublicUser((await repo.updateUser(me.id, { brokerId: null, brokerStatus: null }))!);
  if (me.brokerId === brokerId && me.brokerStatus) return toPublicUser(me);
  const broker = await activeBroker(brokerId);
  const user = await repo.updateUser(me.id, {
    brokerId: broker.id,
    brokerStatus: "pending",
    brokerageName: me.brokerageName ?? broker.brokerageName,
    brokeragePhone: me.brokeragePhone ?? broker.brokeragePhone,
  });
  return toPublicUser(user!);
}

/** Enforce login policy when Better Auth creates a new session. */
export async function checkCanSignIn(userId: string, adminOnly = false): Promise<string | null> {
  const user = await repo.findUserById(userId);
  if (!user) return "Account not found.";
  if (user.status === "removed") return "This account has been removed. Contact a SpaceMatch admin.";
  if (adminOnly && user.role !== "admin") return "This workspace requires an active administrator account.";
  // Preserve administrator access so a domain change cannot lock everyone out of Settings.
  if (user.role === "admin") return null;
  const domain = user.email.trim().toLowerCase().split("@").at(-1) ?? "";
  if (!(await getLoginDomains()).includes(domain)) {
    return "Your email domain is not allowed to sign in. Contact a SpaceMatch admin.";
  }
  return null;
}

export async function recordLogin(userId: string): Promise<void> {
  await repo.updateUser(userId, { lastLoginAt: new Date() });
}

// ---------- Signed-in user ----------

export async function getMe(actor: AuthUser): Promise<PublicUser> {
  const user = await repo.findUserById(actor.id);
  if (!user) throw notFound("Your account was not found.");
  return toPublicUser(user);
}

export async function updateMe(
  actor: AuthUser,
  patch: {
    name?: string; phone?: string | null; title?: string | null; licenseNo?: string | null; bio?: string | null;
    brokerageName?: string | null; brokeragePhone?: string | null; preferredLanguages?: string[];
  },
): Promise<PublicUser> {
  const { preferredLanguages, ...rest } = patch;
  const user = await repo.updateUser(actor.id, { ...rest, ...(preferredLanguages ? { preferredLanguages: cleanLanguages(preferredLanguages) } : {}) });
  if (!user) throw notFound("Your account was not found.");
  return toPublicUser(user);
}

/** The "your details" step after joining: saves the profile and marks onboarding done. */
export async function completeOnboarding(
  actor: AuthUser,
  input: {
    name: string; phone: string; title?: string | null; licenseNo: string; bio?: string | null;
    accountType?: "agent" | "broker"; brokerId?: string | null; brokerageName?: string | null; brokeragePhone?: string | null;
    preferredLanguages?: string[];
  },
): Promise<PublicUser> {
  if (input.name.trim().split(/\s+/).length < 2) throw badRequest("Add your first and last name.");
  if (!input.licenseNo?.trim()) throw badRequest("Add your license number.");
  if (input.phone.replace(/\D/g, "").length < 10) throw badRequest("Add your cell number (10 digits).");
  const me = await repo.findUserById(actor.id);
  if (!me) throw notFound("Your account was not found.");
  const update: Parameters<typeof repo.updateUser>[1] = {
    name: input.name.trim().replace(/\s+/g, " "),
    phone: input.phone.trim(),
    title: input.title?.trim() || null,
    licenseNo: input.licenseNo.trim(),
    bio: input.bio?.trim() || null,
    ...(input.preferredLanguages ? { preferredLanguages: cleanLanguages(input.preferredLanguages) } : {}),
    brokerageName: input.brokerageName?.trim() || me.brokerageName || null,
    brokeragePhone: input.brokeragePhone?.trim() || me.brokeragePhone || null,
    onboardedAt: new Date(),
  };
  // Self sign-up picks agent or broker on its first onboarding (an invitation's role is kept).
  let role = me.role;
  const invited = !!(await repo.findInvitation(me.email));
  if (input.accountType && !me.onboardedAt && !invited && (me.role === "agent" || me.role === "broker")) role = input.accountType;
  if (role !== me.role) update.role = role;
  if (role === "broker") {
    update.brokerId = null;
    update.brokerStatus = null;
  } else if (role === "agent" && input.brokerId && !(me.brokerId && me.brokerStatus === "active")) {
    // Not already placed under a broker by an invitation: ask the chosen broker (they approve).
    const broker = await activeBroker(input.brokerId);
    update.brokerId = broker.id;
    update.brokerStatus = "pending";
    update.brokerageName ??= broker.brokerageName;
    update.brokeragePhone ??= broker.brokeragePhone;
  }
  const user = await repo.updateUser(actor.id, update);
  if (!user) throw notFound("Your account was not found.");
  return toPublicUser(user);
}

/** The Hub tour was finished or skipped: don't show it again. */
export async function finishTour(actor: AuthUser): Promise<PublicUser> {
  const user = await repo.updateUser(actor.id, { tourCompletedAt: new Date() });
  if (!user) throw notFound("Your account was not found.");
  return toPublicUser(user);
}

export const cmaHeadshotKey = (userId: string) => `cma-headshots/${userId}`;

/** Roster headshot (Why SpaceMatch page, business card, reel end card), versioned so caches built from it refresh. */
const rosterHeadshotKey = (userId: string, type: string) => `headshots/${userId}/${Date.now()}.${type.split("/")[1]}`;

export async function getCmaHeadshot(actor: AuthUser) {
  if (!config.storage.isConfigured) return { url: null };
  const key = cmaHeadshotKey(actor.id);
  if (await reportObjectExists(key)) return { url: await signedDownloadUrl(key, 900) };
  // Agents moved over from the old Hub may only have a roster photo.
  const user = await repo.findUserById(actor.id);
  return { url: user?.photoKey ? await signedDownloadUrl(user.photoKey, 900).catch(() => null) : null };
}

function headshotMime(body: Buffer) {
  if (body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (body.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return "image/jpeg";
  if (body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export async function putCmaHeadshot(actor: AuthUser, body: unknown) {
  if (!Buffer.isBuffer(body) || body.length > 3 * 1024 * 1024) throw badRequest("Choose a JPEG, PNG or WebP image up to 3 MB.");
  const type = headshotMime(body);
  if (!type) throw badRequest("Choose a valid JPEG, PNG or WebP image.");
  const key = cmaHeadshotKey(actor.id);
  const roster = rosterHeadshotKey(actor.id, type);
  // One upload is the agent's headshot everywhere: CMA reports and the roster photo.
  await Promise.all([putObject(key, body, type, AbortSignal.timeout(10_000)), putObject(roster, body, type, AbortSignal.timeout(10_000))]);
  await repo.updateUser(actor.id, { photoKey: roster });
  await invalidateAgentDraftExports(actor.email);
  return { url: await signedDownloadUrl(key, 900) };
}

// ---------- For other modules ----------

/** An active user by id (e.g. the agent a listing is assigned to), or undefined. */
export async function findActiveUser(id: string): Promise<Pick<UserRow, "id" | "email" | "name" | "phone" | "role"> | undefined> {
  const u = await repo.findUserById(id);
  return u && u.status === "active" ? { id: u.id, email: u.email, name: u.name, phone: u.phone, role: u.role } : undefined;
}

/** An active user by email (e.g. a listing's agent shown on the seller page), or undefined. */
export async function findActiveUserByEmail(email: string): Promise<Pick<UserRow, "id" | "email" | "name" | "phone" | "role"> | undefined> {
  const u = await repo.findUserByEmail(email);
  return u && u.status === "active" ? { id: u.id, email: u.email, name: u.name, phone: u.phone, role: u.role } : undefined;
}

/** The active users among these email addresses. */
export async function findActiveUsersByEmails(emails: string[]): Promise<AuthUser[]> {
  return (await repo.findUsersByEmails(emails)).filter(u => u.status === "active").map(u => ({ id: u.id, email: u.email, name: u.name, role: u.role }));
}

/** Report-facing fields from the active listing agent's roster profile. */
export async function findReportAgentProfile(email: string) {
  const user = await repo.findUserByEmail(email);
  if (!user || user.status !== "active") return null;
  const { id, name, title, bio, licenseNo, phone, photoKey } = user;
  return { id, name, title, bio, licenseNo, phone, photoKey };
}

/** Emails of active users with any of these roles. */
export async function listEmailsByRoles(roles: repo.Role[]): Promise<string[]> {
  return (await repo.listUsers({ status: "active" })).filter(u => roles.includes(u.role)).map(u => u.email);
}

/** Emails of active admins and ops (who review and approve team items). */
export async function listStaffEmails(): Promise<string[]> {
  return (await repo.listUsers({ status: "active" })).filter(u => u.role === "admin" || u.role === "ops").map(u => u.email);
}

/**
 * The team roster for agent pickers, business cards and public "meet your agent" pages: active
 * agents and admins (ops and guests aren't agents). Same fields the old public roster had.
 */
export async function listRoster() {
  const rows = (await repo.listUsers({ status: "active" })).filter(u => u.role === "agent" || u.role === "broker" || u.role === "admin");
  return Promise.all(
    rows.map(async u => ({
      name: u.name,
      email: u.email,
      phone: u.phone ?? "",
      title: u.title ?? undefined,
      lic: u.licenseNo ?? undefined,
      bio: u.bio ?? undefined,
      photo: u.photoKey ? await signedDownloadUrl(u.photoKey, 24 * 3600).catch(() => undefined) : undefined,
    })),
  );
}

/** Stable image links for email signatures. Only headshots from the public roster are exposed. */
export async function rosterHeadshot(email: string) {
  const user = await repo.findUserByEmail(email.toLowerCase());
  if (!user?.photoKey || user.status !== "active" || (user.role !== "agent" && user.role !== "broker" && user.role !== "admin")) {
    throw notFound("Roster headshot not found.");
  }
  return signedDownloadUrl(user.photoKey, 3600);
}

/** People a listing (or other work) can be assigned to: active agents, ops and admins. */
export async function listAssignableAgents(): Promise<{ id: string; name: string; email: string; role: repo.Role }[]> {
  return (await repo.listUsers({ status: "active" }))
    .filter(u => u.role === "agent" || u.role === "broker" || u.role === "ops" || u.role === "admin")
    .map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role }));
}

// ---------- Admin ----------

export async function listUsers(filter: { role?: repo.Role; status?: repo.Status }): Promise<PublicUser[]> {
  return (await repo.listUsers(filter)).map(toPublicUser);
}

export async function adminUpdateUser(
  actor: AuthUser,
  id: string,
  patch: {
    role?: repo.Role;
    status?: repo.Status;
    name?: string;
    phone?: string | null;
    title?: string | null;
    licenseNo?: string | null;
    bio?: string | null;
    driveFolderId?: string | null;
    brokerId?: string | null;
    brokerageName?: string | null;
    brokeragePhone?: string | null;
  },
): Promise<PublicUser> {
  const target = await repo.findUserById(id);
  if (!target) throw notFound("User not found.");
  if (patch.brokerId) {
    if ((patch.role ?? target.role) !== "agent") throw badRequest("Only agents can be put under a broker.");
    await activeBroker(patch.brokerId);
  }
  if (!canManageRole(actor, target.role) || (patch.role && !canManageRole(actor, patch.role))) {
    throw forbidden("Only admins can manage accounts with this role.");
  }
  if (target.id === actor.id && ((patch.role && patch.role !== target.role) || patch.status === "removed")) {
    throw badRequest("You can't remove yourself or change your own role.");
  }

  const update: Parameters<typeof repo.updateUser>[1] = { ...patch };
  if (patch.brokerId !== undefined) update.brokerStatus = patch.brokerId ? "active" : null; // an admin's placement needs no approval
  // No longer a broker: their agents are released (their listings and leads stay theirs).
  if (target.role === "broker" && patch.role && patch.role !== "broker") {
    for (const a of (await repo.listUsers({})).filter(u => u.brokerId === target.id)) await repo.updateUser(a.id, { brokerId: null, brokerStatus: null });
  }
  if (patch.role && patch.role !== "agent" && target.brokerId) {
    update.brokerId = null;
    update.brokerStatus = null;
  }
  if (patch.status === "removed" && target.status !== "removed") update.removedAt = new Date();
  if (patch.status === "active" && target.status === "removed") {
    update.removedAt = null;
    // Restoring someone who asked to be deleted cancels the request (and any open "View as").
    update.deletionRequestedAt = null;
    update.deletionReason = null;
    await endViewsOf(id, "restored");
  }

  const user = await repo.updateUser(id, update);
  // Removing someone signs them out on every device straight away.
  if (patch.status === "removed") await repo.deleteSessionsForUser(id);
  return toPublicUser(user!);
}

export async function listInvitations(): Promise<InvitationRow[]> {
  return repo.listInvitations();
}

export async function revokeInvitation(email: string): Promise<InvitationRow> {
  const row = await repo.revokeInvitation(email);
  if (!row) throw notFound("Invitation not found.");
  await repo.expireAccessLinks(email); // the emailed link stops working too
  return row;
}

// ---------- Account deletion ----------

/**
 * Settings → Delete account. Access is revoked right away (signed out everywhere, can't sign in) and admins
 * are told; nothing is deleted yet. An admin then restores access, views the account, or deletes it for good.
 */
export async function requestDeletion(actor: AuthUser, reason?: string): Promise<{ ok: true }> {
  const user = await repo.findUserById(actor.id);
  if (!user) throw notFound("Your account was not found.");
  if (user.role === "admin") throw badRequest("Admin accounts can't be deleted from here. Ask another admin.");
  const now = new Date();
  await repo.updateUser(user.id, { status: "removed", removedAt: now, deletionRequestedAt: now, deletionReason: reason?.trim() || null });
  await repo.deleteSessionsForUser(user.id);
  const admins = await repo.listUsers({ status: "active" }).then(rows => rows.filter(u => u.role === "admin").map(u => u.email));
  const { notifyDeletionRequested } = await import("./user.mail.js");
  await notifyDeletionRequested(admins, { name: user.name, email: user.email, reason: reason?.trim() || "" }).catch(() => null);
  return { ok: true };
}

/**
 * Admin: delete an account for good. Only accounts whose access is already removed, never an admin's, and the admin
 * types the email to confirm. Removes the login (sessions, passwords), the profile, headshots, notification settings,
 * phone subscriptions and personal connections (Follow Up Boss, dotloop, own Drive, past clients). Team records the
 * person worked on (listings, CMAs, leads, orders) stay, still showing their name and email.
 */
export async function deleteUserPermanently(actor: AuthUser, id: string, confirmEmail: string): Promise<{ ok: true; email: string; files: number; voice: boolean }> {
  const target = await repo.findUserById(id);
  if (!target) throw notFound("User not found.");
  if (target.id === actor.id) throw badRequest("You can't delete your own account.");
  if (target.role === "admin") throw badRequest("Change their role first: admin accounts can't be deleted.");
  if (target.status !== "removed") throw badRequest("Remove their access first.");
  if (confirmEmail.trim().toLowerCase() !== target.email.toLowerCase()) throw badRequest("Type their email exactly to confirm.");
  await endViewsOf(target.id, "deleted");
  await repo.deleteSessionsForUser(target.id);
  // Their files first: if storage can't be cleaned, nothing else is deleted and the admin can try again.
  const { deleteUserFiles } = await import("./user.files.js");
  const removed = await deleteUserFiles({ id: target.id, email: target.email }).catch(e => {
    logger.warn("account deletion: files not removed", { user: target.id, error: String((e as Error)?.message ?? e).slice(0, 300) });
    throw new HttpError(502, "files_not_deleted", "Their files couldn't all be removed from storage, so the account wasn't deleted. Try again in a minute.");
  });
  // Their Google Calendar connection (its sign-in is revoked unless another Hub connection uses that Google account).
  const { forgetUser } = await import("../calendar/calendar.service.js");
  await forgetUser(target.email).catch(e => logger.warn("account deletion: calendar not disconnected", { user: target.id, error: String(e).slice(0, 200) }));
  await repo.deletePersonalData(target.id, target.email);
  return { ok: true, email: target.email, ...removed };
}

// ---------- Welcome email ----------

/** Sends the welcome email once (invite accepted with a first password, or sign-up email confirmed). Never throws. */
export async function sendWelcome(userId: string): Promise<void> {
  try {
    const user = await repo.claimWelcome(userId);
    if (!user || user.status !== "active") return;
    const { welcomeEmail } = await import("../../integrations/email/templates/welcome.js");
    const { sendMail } = await import("../../integrations/email/mailer.js");
    const { hubLink } = await import("../../integrations/email/layout.js");
    const result = await sendMail(welcomeEmail({ to: user.email, name: user.name, hubUrl: hubLink("/home") }));
    if (result.status === "failed") await repo.unclaimWelcome(userId); // try again next time they finish a step
  } catch {
    // best-effort: joining never fails because of the welcome email
  }
}
