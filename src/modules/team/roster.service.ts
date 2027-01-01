// Team roster and agent logins for admins + ops (was convex/roster.ts and convex/hubLogins.ts).
// Adding an agent creates their Hub account (email already confirmed) and their Drive video folder, and
// emails them an invite link to choose their own password (users/access-link.service.ts). Resetting a
// login emails a new-password link. Removing someone blocks sign-in and signs them out everywhere.
import { and, eq, inArray } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { putObject, signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound } from "../../utils/http-error.js";
import { getAuth } from "../auth/auth.js";
import { accounts } from "../auth/auth.model.js";
import { ensureAgentFolder } from "../drive/drive.service.js";
import { checkEmailDomain } from "../settings/login-domains.service.js";
import { hasPassword, sendAccessLink } from "../users/access-link.service.js";
import { users, type UserRow } from "../users/user.model.js";
import * as userRepo from "../users/user.repository.js";
import { can, canManageRole } from "../../shared/permissions.js";
import { agentId } from "../mred/mred.defs.js";

const isStaff = (a: AuthUser) => can(a, "team.manage");
const mustStaff = (a: AuthUser) => { if (!isStaff(a)) throw forbidden("Only admins and ops can change the team roster."); };
const clean = (s: string | undefined, max: number) => (s ?? "").trim().replace(/[ \t]+\n/g, "\n").slice(0, max);
const errOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const slug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;

async function credentialUserIds(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = await getOrm().select({ userId: accounts.userId }).from(accounts)
    .where(and(inArray(accounts.userId, ids), eq(accounts.providerId, "credential")));
  return new Set(rows.map(r => r.userId));
}

/** Email someone a link to choose their password: an invite if they never had one, else a reset. */
async function emailLink(actor: AuthUser, user: UserRow) {
  try {
    const had = await hasPassword(user.id);
    const sent = await sendAccessLink({ email: user.email, purpose: had ? "reset" : "invite", by: actor, name: user.name });
    return { ...sent, created: !had, loginError: null };
  } catch (e) {
    return { emailSent: false, link: null, emailError: null, expiresAt: null, created: false, loginError: errOf(e) };
  }
}

const canRemove = (actor: AuthUser, u: UserRow) => u.role !== "admin" && u.email !== actor.email.toLowerCase();

// ---------- Roster ----------

export async function roster(actor: AuthUser) {
  mustStaff(actor);
  const all = await getOrm().select().from(users).orderBy(users.name);
  const active = all.filter(u => u.status === "active" && u.role !== "guest");
  const logins = await credentialUserIds(active.map(u => u.id));
  return {
    agents: await Promise.all(active.map(async u => ({
      name: u.name, email: u.email, phone: u.phone ?? "", title: u.title ?? "", lic: u.licenseNo ?? "", mredId: u.mredAgentId ?? "", bio: u.bio ?? "",
      photo: u.photoKey ? await signedDownloadUrl(u.photoKey, 12 * 3600).catch(() => "") : "",
      role: u.role, added: !!u.addedBy, addedAt: u.addedBy ? u.createdAt.getTime() : null,
      hasLogin: logins.has(u.id), folderUrl: u.driveFolderId ? folderUrl(u.driveFolderId) : null, folderError: null,
      canRemove: canRemove(actor, u),
    }))),
    removed: all.filter(u => u.status === "removed")
      .sort((a, b) => (b.removedAt?.getTime() ?? 0) - (a.removedAt?.getTime() ?? 0))
      .map(u => ({ name: u.name, email: u.email, removedAt: u.removedAt?.getTime() ?? null })),
    me: actor.email.toLowerCase(),
  };
}

async function makeFolder(email: string) {
  try {
    const f = await ensureAgentFolder(email);
    return { folderUrl: f.url, folderError: null };
  } catch (e) {
    return { folderUrl: null, folderError: errOf(e) };
  }
}

export type RosterInput = { email: string; name: string; phone: string; title?: string; lic?: string; mredId?: string; bio?: string; isNew: boolean };

/** Add a new agent (isNew) or edit someone on the team. A new agent gets a login and a Drive video folder. */
export async function saveAgent(actor: AuthUser, a: RosterInput) {
  mustStaff(actor);
  const email = a.email.trim().toLowerCase();
  const name = clean(a.name, 60).replace(/\s+/g, " ");
  const phone = clean(a.phone, 30);
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw badRequest("Enter their email address.");
  const domain = await checkEmailDomain(email); // Settings › Login domains
  if (!domain.ok) throw badRequest(domain.message);
  if (name.split(" ").length < 2) throw badRequest("Add their first and last name.");
  if (phone.replace(/\D/g, "").length < 10) throw badRequest("Add their cell number.");
  const existing = await userRepo.findUserByEmail(email);
  if (a.isNew && existing?.status === "removed") throw badRequest(`${existing.name} was removed. Use Restore under Former members instead.`);
  if (a.isNew && existing) throw badRequest(`${existing.name} is already on the team (${email}).`);
  if (!a.isNew && !existing) throw notFound("That agent isn't on the team.");
  const clash = (await getOrm().select({ name: users.name, email: users.email }).from(users).where(eq(users.status, "active")))
    .find(u => slug(u.name) === slug(name) && u.email !== email);
  if (clash) throw badRequest(`${clash.name} already uses that name. Add a middle initial.`);
  const profile = { name, phone, title: clean(a.title, 80) || null, licenseNo: clean(a.lic, 40) || null, ...(a.bio !== undefined ? { bio: clean(a.bio, 1500) || null } : {}), ...(a.mredId !== undefined ? { mredAgentId: agentId(a.mredId) || null } : {}) };

  if (!a.isNew) {
    if (!canManageRole(actor, existing!.role)) throw forbidden("Only admins can edit this account.");
    await userRepo.updateUser(existing!.id, profile);
    return { invited: false, emailSent: false, link: null, emailError: null, loginError: null };
  }
  // Same rules as sign-up (allowed domain → role), but made by staff: email already confirmed, no password
  // yet. The invite email lets them choose one; until then they can't sign in.
  const ctx = await getAuth().$context;
  const created = await ctx.internalAdapter.createUser({ email, name, emailVerified: true }, { method: "admin" });
  const user = (await userRepo.updateUser(created.id, { ...profile, addedBy: actor.email.toLowerCase() }))!;
  await userRepo.upsertInvitation({ email, role: user.role, invitedBy: actor.email, name }); // shows on Invitations until they join
  const folder = await makeFolder(email);
  const { created: _c, ...sent } = await emailLink(actor, user);
  return { invited: true, email, ...sent, ...folder };
}

/** Square JPEG headshot from the roster screen; also the photo on their Why page, card and reels. */
export async function setPhoto(actor: AuthUser, email: string, body: unknown) {
  mustStaff(actor);
  if (!Buffer.isBuffer(body) || body.length > 3 * 1024 * 1024) throw badRequest("Choose a photo up to 3 MB.");
  if (!body.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) throw badRequest("The photo must be a JPEG.");
  const user = await userRepo.findUserByEmail(email.toLowerCase());
  if (!user) throw notFound("That agent isn't on the team.");
  const key = `headshots/${user.id}/${Date.now()}.jpeg`;
  await putObject(key, body, "image/jpeg", AbortSignal.timeout(10_000));
  await userRepo.updateUser(user.id, { photoKey: key });
  return { photo: await signedDownloadUrl(key, 12 * 3600) };
}

export async function removeAgent(actor: AuthUser, email: string) {
  mustStaff(actor);
  const user = await userRepo.findUserByEmail(email.toLowerCase());
  if (!user || user.status !== "active") throw notFound("That agent isn't on the team.");
  if (user.role === "admin") throw badRequest("Admins can't be removed here.");
  if (!canManageRole(actor, user.role)) throw forbidden("Only admins can remove this account.");
  if (user.email === actor.email.toLowerCase()) throw badRequest("You can't remove yourself.");
  await userRepo.updateUser(user.id, { status: "removed", removedAt: new Date() });
  await userRepo.deleteSessionsForUser(user.id); // signed out everywhere; sign-in is blocked while removed
  return { name: user.name };
}

/** Bring back someone removed and email them a link to choose a new password. */
export async function restoreAgent(actor: AuthUser, email: string) {
  mustStaff(actor);
  const user = await userRepo.findUserByEmail(email.toLowerCase());
  if (!user || user.status !== "removed") throw badRequest("Not a former member.");
  if (!canManageRole(actor, user.role)) throw forbidden("Only admins can restore this account.");
  const back = (await userRepo.updateUser(user.id, { status: "active", removedAt: null }))!;
  const { created: _c, ...sent } = await emailLink(actor, back);
  return { name: back.name, email: back.email, ...sent };
}

export async function retryFolder(actor: AuthUser, email: string) {
  mustStaff(actor);
  const r = await makeFolder(email.toLowerCase());
  return r.folderError ? { error: r.folderError } : { folderUrl: r.folderUrl };
}

// ---------- Agent logins ----------

export async function logins(actor: AuthUser) {
  mustStaff(actor);
  const rows = (await getOrm().select().from(users).where(eq(users.status, "active"))).filter(u => !u.email.startsWith("space-session"));
  const has = await credentialUserIds(rows.map(u => u.id));
  return rows
    .map(u => ({
      name: u.role === "guest" ? `${u.name} (guest)` : u.name, email: u.email,
      hasLogin: has.has(u.id), verified: u.emailVerified, lastSignIn: u.lastLoginAt?.getTime() ?? null,
    }))
    .sort((x, y) => Number(x.hasLogin) - Number(y.hasLogin) || x.name.localeCompare(y.name));
}

/** Email a link to choose a password: an invite when they have no login yet, else a reset. The old
 *  password keeps working until they set the new one (their sessions end then). */
export async function resetLogin(actor: AuthUser, email: string) {
  mustStaff(actor);
  const user = await userRepo.findUserByEmail(email.toLowerCase());
  if (!user) throw notFound("No Hub account for that email. Add them on Team roster first.");
  if (user.status === "removed") throw badRequest("Former team member: no Hub access.");
  if (!canManageRole(actor, user.role)) throw forbidden("Only admins can reset this account's password.");
  const had = await hasPassword(user.id);
  const sent = await sendAccessLink({ email: user.email, purpose: had ? "reset" : "invite", by: actor, name: user.name });
  return { email: user.email, name: user.name, created: !had, ...sent };
}
