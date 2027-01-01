// Users of the Hub and invitations for people outside the allowed email domain.
// The users table is also Better Auth's "user" table (extra columns are declared in auth.ts).
import { type AnyPgColumn, boolean, index, pgEnum, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** Replaces ADMIN_EMAILS / OPS_EMAILS / GUESTS lists in the old convex/agentsData.ts. */
export const userRole = pgEnum("user_role", ["admin", "ops", "agent", "guest", "broker"]);
/** An agent's link to their broker: "pending" = the agent asked, the broker hasn't approved yet. */
export const brokerLinkStatus = pgEnum("broker_link_status", ["pending", "active"]);
/** removed = can't sign in; hidden from pickers and lead routing (was REMOVED_EMAILS). */
export const userStatus = pgEnum("user_status", ["active", "removed"]);

const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const users = pgTable(
  "users",
  {
    id: text().primaryKey(),
    // Better Auth core fields
    name: text().notNull(),
    email: text().notNull().unique(), // stored lower-case; the agent identity across the app
    emailVerified: boolean().notNull().default(false),
    image: text(),
    // Hub fields (from the old roster table)
    role: userRole().notNull().default("agent"),
    status: userStatus().notNull().default("active"),
    phone: text(),
    title: text(),
    licenseNo: text(),
    mredAgentId: text(), // their MRED (connectMLS) agent ID: which MLS sales are theirs (Team roster)
    // Languages they want the Hub (Kohda) to use with them, first choice first. Default English.
    preferredLanguages: text().array().notNull().default(["en"]),
    bio: text(),
    photoKey: text(), // storage key of the headshot
    driveFolderId: text(), // agent's Google Drive video folder
    addedBy: text(), // email of the admin who added them
    removedAt: timestamp({ withTimezone: true }),
    // The user asked to delete their account (Settings): access is revoked (status "removed") and admins
    // decide: restore, delete permanently, or look at the account first ("View as", read-only).
    deletionRequestedAt: timestamp({ withTimezone: true }),
    deletionReason: text(),
    lastLoginAt: timestamp({ withTimezone: true }),
    onboardedAt: timestamp({ withTimezone: true }), // finished the "your details" step after joining
    tourCompletedAt: timestamp({ withTimezone: true }), // finished or skipped the Hub tour
    welcomeSentAt: timestamp({ withTimezone: true }), // welcome email sent (once, after they finished joining)
    // Brokerage. Agents: the broker (a user with role "broker") they work under, and the brokerage's office
    // number. Brokers: their brokerage's name and office number.
    brokerId: text().references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    brokerStatus: brokerLinkStatus(),
    brokerageName: text(),
    brokeragePhone: text(),
    ...timestamps,
  },
  t => [index("users_role_idx").on(t.role), index("users_status_idx").on(t.status), index("users_broker_idx").on(t.brokerId)],
).enableRLS();

/** People allowed to sign up although their email domain isn't allowed (guests), or who get a
 *  role other than "agent" when they sign up (admins, ops). */
export const userInvitations = pgTable("user_invitations", {
  email: text().primaryKey(), // lower-case
  role: userRole().notNull().default("guest"),
  invitedBy: text().notNull(), // email of the inviter, or "seed"
  name: text(), // the invitee's name, when the inviter gave one
  note: text(),
  brokerId: text(), // the broker they join under (set when a broker, or an admin for a broker, invites an agent)
  acceptedAt: timestamp({ withTimezone: true }),
  revokedAt: timestamp({ withTimezone: true }),
  ...timestamps,
}).enableRLS();

/** One-time links emailed to people: "invite" (join the Hub and choose a password) or "reset"
 *  (choose a new password). Only the SHA-256 of the token is stored. */
export const accessLinkPurpose = pgEnum("access_link_purpose", ["invite", "reset"]);
export const userAccessLinks = pgTable(
  "user_access_links",
  {
    id: text().primaryKey(),
    email: text().notNull(), // lower-case
    purpose: accessLinkPurpose().notNull(),
    tokenHash: text().notNull().unique(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdBy: text().notNull(), // email of the admin/ops who sent it
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [index("user_access_links_email_idx").on(t.email)],
).enableRLS();

/** Admin "View as" an account (read-only, one browser tab). Only the SHA-256 of the token is stored; the rows
 *  stay as the audit log of who looked at which account and when. */
export const viewAsSessions = pgTable(
  "view_as_sessions",
  {
    id: text().primaryKey(),
    tokenHash: text().notNull().unique(),
    adminId: text().notNull(),
    adminEmail: text().notNull(),
    userId: text().notNull(),
    userEmail: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
    endReason: text(), // closed | ended | expired | replaced | deleted
  },
  t => [index("view_as_sessions_user_idx").on(t.userId), index("view_as_sessions_admin_idx").on(t.adminId)],
).enableRLS();

export type UserRow = typeof users.$inferSelect;
export type ViewAsRow = typeof viewAsSessions.$inferSelect;
export type AccessLinkRow = typeof userAccessLinks.$inferSelect;
export type InvitationRow = typeof userInvitations.$inferSelect;
