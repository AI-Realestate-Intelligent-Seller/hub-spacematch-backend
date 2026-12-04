// Team roster and agent logins for admins + ops (was convex/roster.ts and convex/hubLogins.ts).
// Adding an agent creates their Hub account with a temporary password to text them (pre-verified, so no
// email code) and their Drive video folder. Removing one blocks sign-in and signs them out everywhere.
import { randomInt } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { putObject, signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound } from "../../utils/http-error.js";
import { getAuth } from "../auth/auth.js";
import { accounts } from "../auth/auth.model.js";
import { ensureAgentFolder } from "../drive/drive.service.js";
import { users, type UserRow } from "../users/user.model.js";
import * as userRepo from "../users/user.repository.js";

const isStaff = (a: AuthUser) => a.role === "admin" || a.role === "ops";
const mustStaff = (a: AuthUser) => { if (!isStaff(a)) throw forbidden("Only admins and ops can change the team roster."); };
const clean = (s: string | undefined, max: number) => (s ?? "").trim().replace(/[ \t]+\n/g, "\n").slice(0, max);
const errOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const slug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;

const WORDS = ["Lake", "River", "Maple", "Harbor", "Cedar", "Summit", "Willow", "Granite", "Bridge", "Garden", "Loop", "Shore"];
const tempPassword = () => `${WORDS[randomInt(WORDS.length)]}-${WORDS[randomInt(WORDS.length)]}-${1000 + randomInt(9000)}`;

async function credentialUserIds(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = await getOrm().select({ userId: accounts.userId }).from(accounts)
    .where(and(inArray(accounts.userId, ids), eq(accounts.providerId, "credential")));
  return new Set(rows.map(r => r.userId));
}

/** Give a user a temporary password (create the email + password sign-in if they have none). Pre-verified. */
async function issuePassword(user: UserRow) {
  const ctx = await getAuth().$context;
  const password = tempPassword();
  const hash = await ctx.password.hash(password);
  const has = (await credentialUserIds([user.id])).has(user.id);
  if (has) await ctx.internalAdapter.updatePassword(user.id, hash);
  else await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash });
  if (!user.emailVerified) await userRepo.setEmailVerified(user.email);
  return { password, created: !has };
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
      name: u.name, email: u.email, phone: u.phone ?? "", title: u.title ?? "", lic: u.licenseNo ?? "", bio: u.bio ?? "",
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

export type RosterInput = { email: string; name: string; phone: string; title?: string; lic?: string; bio?: string; isNew: boolean };

/** Add a new agent (isNew) or edit someone on the team. A new agent gets a login and a Drive video folder. */
export async function saveAgent(actor: AuthUser, a: RosterInput) {
  mustStaff(actor);
  const email = a.email.trim().toLowerCase();
  const name = clean(a.name, 60).replace(/\s+/g, " ");
  const phone = clean(a.phone, 30);
  const domains = config.auth.allowedEmailDomains;
  if (!/^[^@\s]+@[^@\s]+$/.test(email) || !domains.includes(email.split("@")[1] ?? "")) throw badRequest(`Use their @${domains[0]} email.`);
  if (name.split(" ").length < 2) throw badRequest("Add their first and last name.");
  if (phone.replace(/\D/g, "").length < 10) throw badRequest("Add their cell number.");
  const existing = await userRepo.findUserByEmail(email);
  if (a.isNew && existing?.status === "removed") throw badRequest(`${existing.name} was removed. Use Restore under Former members instead.`);
  if (a.isNew && existing) throw badRequest(`${existing.name} is already on the team (${email}).`);
  if (!a.isNew && !existing) throw notFound("That agent isn't on the team.");
  const clash = (await getOrm().select({ name: users.name, email: users.email }).from(users).where(eq(users.status, "active")))
    .find(u => slug(u.name) === slug(name) && u.email !== email);
  if (clash) throw badRequest(`${clash.name} already uses that name. Add a middle initial.`);
  const profile = { name, phone, title: clean(a.title, 80) || null, licenseNo: clean(a.lic, 40) || null, ...(a.bio !== undefined ? { bio: clean(a.bio, 1500) || null } : {}) };

  if (!a.isNew) {
    if (existing!.role === "admin" && actor.role !== "admin") throw forbidden("Only admins can edit an admin.");
    await userRepo.updateUser(existing!.id, profile);
    return { password: null, loginError: null };
  }
  // Same rules as sign-up (allowed domain → role), but made by staff: verified, with a temporary password.
  const ctx = await getAuth().$context;
  const created = await ctx.internalAdapter.createUser({ email, name, emailVerified: true }, { method: "admin" });
  const user = (await userRepo.updateUser(created.id, { ...profile, addedBy: actor.email.toLowerCase() }))!;
  const folder = await makeFolder(email);
  try {
    const { password } = await issuePassword(user);
    return { password, loginError: null, ...folder };
  } catch (e) {
    return { password: null, loginError: errOf(e), ...folder };
  }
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
  if (user.email === actor.email.toLowerCase()) throw badRequest("You can't remove yourself.");
  await userRepo.updateUser(user.id, { status: "removed", removedAt: new Date() });
  await userRepo.deleteSessionsForUser(user.id); // signed out everywhere; sign-in is blocked while removed
  return { name: user.name };
}

/** Bring back someone removed, with a fresh temporary password. */
export async function restoreAgent(actor: AuthUser, email: string) {
  mustStaff(actor);
  const user = await userRepo.findUserByEmail(email.toLowerCase());
  if (!user || user.status !== "removed") throw badRequest("Not a former member.");
  const back = (await userRepo.updateUser(user.id, { status: "active", removedAt: null }))!;
  try {
    const { password } = await issuePassword(back);
    return { name: back.name, password, loginError: null };
  } catch (e) {
    return { name: back.name, password: null, loginError: errOf(e) };
  }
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

/** Create or reset a login. Returns the temporary password to text them. */
export async function resetLogin(actor: AuthUser, email: string) {
  mustStaff(actor);
  const user = await userRepo.findUserByEmail(email.toLowerCase());
  if (!user) throw notFound("No Hub account for that email. Add them on Team roster first.");
  if (user.status === "removed") throw badRequest("Former team member: no Hub access.");
  if (user.role === "admin" && actor.role !== "admin") throw forbidden("Only admins can reset an admin's password.");
  const { password, created } = await issuePassword(user);
  await userRepo.deleteSessionsForUser(user.id); // the old password's sessions end too
  return { email: user.email, password, created };
}
