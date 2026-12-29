// What each role may do (admin panel › Permissions). Admins can always do everything; every other
// role has the defaults below, plus or minus what admins changed (saved in app_settings, see
// modules/settings/permissions.service.ts, which loads it before each request).
//
// Check with can(user, "desk.manage") in services, or requirePermission("desk.manage") on routes.
// A check on a person's own things (their listing, their lead) stays next to it: permissions add to that.
import type { Role } from "../types/auth.js";

type Def = { label: string; description: string; defaults: readonly Role[] };
const def = (label: string, description: string, ...defaults: Role[]): Def => ({ label, description, defaults });

export const PERMISSION_GROUPS = {
  "Admin panel": {
    "admin_panel.open": def("Open the admin panel", "They see only the admin pages their other permissions allow"),
  },
  People: {
    "users.manage": def("Manage users and invitations", "Change roles, remove access, invite people. Only admins can touch admin accounts"),
    "team.manage": def("Manage the team roster and logins", "Add, edit, remove and restore agents, and send new password links", "ops"),
    "brokers.view": def("See every brokerage", "Open any broker's dashboard", "ops"),
    "adoption.view": def("See the adoption scoreboard", "Who used the Hub each week"),
    "agents.act_for": def("Open other agents' pages", "Pick an agent on Today, Market Me, Why SpaceMatch, decks, Drive videos and dotloop", "ops"),
  },
  Leads: {
    "desk.manage": def("Work the Lead Desk", "Vet leads, book agents, log outcomes", "ops"),
    "desk.delete": def("Delete Lead Desk leads", "Remove a lead for good. Needs Work the Lead Desk too"),
    "new_leads.manage": def("Work New Leads", "Every new Lofty lead and its next step", "ops"),
    "forms.team": def("See team form responses", "Unassigned and team responses, and assign them to an agent", "ops"),
    "forms.all": def("See every form response", "Also other agents' private responses. Needs See team form responses too"),
    "help.manage": def("Manage help requests", "See, answer and reassign every request", "ops"),
  },
  "Listings and CMAs": {
    "listings.manage": def("Manage every listing", "All listings, plans, open houses and the showing inbox, not just their own", "ops"),
    "cma.manage": def("Manage every CMA", "See all requests, approve extra ones and set the monthly limits. Their own CMAs have no limit"),
    "cma.run": def("Start queued CMAs", "Start any agent's waiting CMA", "ops"),
    "rentals.manage": def("Manage rentals and commission buildings", "Verify buildings and edit any rental source", "ops"),
  },
  "Orders and billing": {
    "ad_orders.manage": def("Manage ad orders", "Approve orders, set prices, see what agents owe"),
    "seller_lists.manage": def("Manage seller lists", "See every order and order for any agent", "ops"),
    "reels.manage": def("Manage Reel Studio", "See every order and work for any agent", "ops"),
    "mailers.manage": def("Manage mailers", "See every mailing and mail for any agent", "ops"),
    "card_payments.manage": def("See card payments", "Every card payment, and pay for any agent's order", "ops"),
  },
  "Agent growth": {
    "growth.manage": def("See every Growth Score", "The team ranking and each agent's card", "ops"),
    "learning.manage": def("Manage the Academy and 90-day plans", "Open any agent's plan and sign off tracks", "ops"),
  },
  "Team and resources": {
    "announcements.post": def("Post announcements", "Post and pin on the team board", "ops"),
    "notifications.manage": def("Manage notifications", "See who has them on, send one, email a reminder", "ops"),
    "email_templates.review": def("Review email templates", "Approve and edit shared templates", "ops"),
    "feedback.review": def("Review feedback", "Approve, decline and delete ideas"),
    "vendors.manage": def("Manage vendors", "Mark Preferred, hide, edit any vendor"),
    "morning_report.view": def("See the full morning report", "The whole team's leads, listings and changes", "ops"),
  },
  Settings: {
    "settings.login_domains": def("Change login domains", "Which email domains may join and sign in"),
  },
} as const satisfies Record<string, Record<string, Def>>;

type UnionKeys<T> = T extends T ? keyof T : never;
export type Permission = UnionKeys<(typeof PERMISSION_GROUPS)[keyof typeof PERMISSION_GROUPS]> & string;

const DEFS = Object.assign({}, ...Object.values(PERMISSION_GROUPS)) as Record<Permission, Def>;
export const PERMISSIONS = Object.keys(DEFS) as Permission[];

/** Never handed to another role: these reach keys, code, the database or other people's accounts. */
export const ADMIN_ONLY = [
  "Change permissions", "Make or edit admins", "Delete an account for good, and View as", "API keys",
  "Coding desk and GitHub", "Kohda settings, knowledge and database tool", "Slack workspaces and the read-aloud voice", "The SpaceMatch Google Drive",
];

/** Admins' changes only: a permission that isn't listed follows its default, so new ones work without a migration. */
export type Overrides = Partial<Record<Role, Partial<Record<Permission, boolean>>>>;

let current: Overrides = {};
export const setCurrentOverrides = (next: Overrides) => { current = next; };

const allows = (role: Role, p: Permission) => role === "admin" || (current[role]?.[p] ?? DEFS[p].defaults.includes(role));

export const can = (user: { role: Role }, p: Permission) => allows(user.role, p);
export const permissionsFor = (role: Role) => PERMISSIONS.filter(p => allows(role, p));
export const defaultsFor = (role: Role) => PERMISSIONS.filter(p => role === "admin" || DEFS[p].defaults.includes(role));

/** The saved form of "this role has exactly these": only what differs from the defaults. */
export function overridesFrom(role: Role, chosen: readonly Permission[]): Partial<Record<Permission, boolean>> {
  return Object.fromEntries(PERMISSIONS.flatMap(p => {
    const on = chosen.includes(p);
    return on === DEFS[p].defaults.includes(role) ? [] : [[p, on]];
  }));
}

/** May this person give someone this role, or manage an account that has it? Nobody can hand out more than they
 *  have. Agent, broker and guest are always fine: people can already sign up as those. */
export function canManageRole(actor: { role: Role }, role: Role): boolean {
  if (actor.role === "admin") return true;
  if (role === "admin") return false;
  return role !== "ops" || permissionsFor(role).every(p => can(actor, p));
}
