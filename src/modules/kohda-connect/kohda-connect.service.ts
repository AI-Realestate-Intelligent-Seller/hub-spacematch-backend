// Onboarding standalone Kohda on the Hub, without a repository: an admin connects it here (Admin > Kohda), the Hub sends
// its app pack (kohda-pack/), and the chosen people get Kohda's chat in place of the older one. Kohda acts from the
// person's own open page, with their own sign-in, so every Hub rule still applies.
import { createHash } from "node:crypto";
import { serializeSignedCookie } from "better-call";
import { z } from "zod";
import { config } from "../../config/index.js";
import * as kohda from "../../integrations/kohda/standalone.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, HttpError, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { open, seal } from "../../utils/secret-box.js";
import { getAuth } from "../auth/auth.js";
import { findActiveUsersByEmails } from "../users/user.service.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { signUser } from "./kohda-connect.tokens.js";
import { pack } from "./pack.generated.js";

const PURPOSE = "kohda-standalone-secret";
const SESSION = "kohda-slack-session";
const SESSION_MS = 30 * 60_000; // longer than any answer; it's ended right after one
// Three rows, so sending the pack never overwrites a switch an admin just changed.
const CONNECTION = "kohda:standalone";
const AUDIENCE = "kohda:standalone:audience";
const PACK = "kohda:standalone:pack";
const ADDRESSES = "kohda:standalone:addresses";
const LAST_PANEL = "kohda:standalone:last-panel"; // not a secret
const RETRY_MS = 5 * 60_000;

type Connection = { panelId: string; secret: string; workspace: string; script: string; connectedAt: string; connectedBy: string };
type Sent = { panelId: string; hash: string; sentAt: string; status: "ready" | "review"; changes: string[] };
export type Audience = "off" | "admins" | "everyone";
export const audienceInput = z.object({ audience: z.enum(["off", "admins", "everyone"]) }).strict();

export const packHash = createHash("sha256").update(JSON.stringify(pack)).digest("hex");

const connection = async () => (await getSetting<Connection | false>(CONNECTION, false)) || null;
const audienceNow = () => getSetting<Audience>(AUDIENCE, "off");
const maySee = (audience: Audience, user: AuthUser) => audience === "everyone" || (audience === "admins" && user.role === "admin");

async function connected(): Promise<Connection> {
  const c = await connection();
  if (!c) throw conflict("Kohda isn't connected to the Hub yet.");
  return c;
}

// ---- Connect -------------------------------------------------------------------------------------------------------

/** The Hub's server connects by itself, with the setup key both sides have: nobody goes to Kohda. */
export async function connect(actor: AuthUser) {
  if (!config.kohda.connectKey) throw serviceUnavailable("Kohda isn't ready to connect yet. Ask the person who runs the Hub's server.");
  // The one it had, also after a disconnect: Kohda goes back to that project and its switches, else it makes a new one.
  const had = (await connection())?.panelId ?? (await getSetting<string | null>(LAST_PANEL, null));
  const { secret, panelId, workspace, script } = await kohda.connectApp(config.kohda.connectKey, {
    name: "SpaceMatch Hub", appUrl: config.appUrl, adminEmail: actor.email, adminName: actor.name, ...(had ? { panelId: had } : {}),
  });
  const saved: Connection = {
    panelId, workspace, script, secret: seal(secret, PURPOSE), connectedAt: new Date().toISOString(), connectedBy: actor.email,
  };
  await setSetting(CONNECTION, saved, actor.email);
  logger.info("kohda-connect: connected", { by: actor.email, workspace });
  await shareAddresses(saved, true);
  // The connection stands even if this fails: Refresh skills sends them again.
  await sync(actor.email).catch(error => logger.warn("kohda-connect: sending the skills failed", { error: String(error).slice(0, 300) }));
  return status();
}

/** Forgets the key and gives everyone the older chat again. The project stays in Kohda until it's deleted there. */
export async function disconnect(actor: AuthUser) {
  await setSetting(AUDIENCE, "off", actor.email);
  const c = await connection();
  if (c) await setSetting(LAST_PANEL, c.panelId, actor.email);
  await setSetting(CONNECTION, false, actor.email); // the column can't be null
  logger.info("kohda-connect: disconnected", { by: actor.email });
  return status();
}

// ---- The pack ------------------------------------------------------------------------------------------------------

export async function sync(by: string): Promise<Sent> {
  const c = await connected();
  const { status: result, changes } = await kohda.sendPack(c.panelId, open(c.secret, PURPOSE), pack);
  const before = await getSetting<Sent | null>(PACK, null);
  // The same files again: Kohda doesn't repeat why they need a look.
  const why = changes.length || result === "ready" || before?.panelId !== c.panelId || before.hash !== packHash ? changes : before.changes;
  const sent: Sent = { panelId: c.panelId, hash: packHash, sentAt: new Date().toISOString(), status: result, changes: why };
  await setSetting(PACK, sent, by);
  return sent;
}

let lastTry = 0;
/** After a release changed the files: the first person to open the chat sends them. It never keeps them from chatting. */
async function syncIfChanged(c: Connection) {
  if (Date.now() - lastTry < RETRY_MS) return;
  const sent = await getSetting<Sent | null>(PACK, null);
  if (sent?.panelId === c.panelId && sent.hash === packHash) return;
  lastTry = Date.now();
  await sync("system").catch(error => logger.warn("kohda-connect: sending new skills failed", { error: String(error).slice(0, 300) }));
}

let lastAddressTry = 0;
/** The Hub's own addresses (APP_URL and CORS_ORIGINS), so the chat opens on each of them and nobody has to allow one in
 * Kohda. Sent again only when there's a new one. A failure never keeps people on a known address from chatting. */
async function shareAddresses(c: Connection, always = false) {
  if (!always && Date.now() - lastAddressTry < RETRY_MS) return;
  const mine = [...new Set([config.appUrl, ...config.cors.origins].map(a => a.replace(/\/+$/, "")))];
  const sent = await getSetting<{ panelId: string; addresses: string[] } | null>(ADDRESSES, null);
  const known = sent?.panelId === c.panelId ? sent.addresses : [];
  if (!always && mine.every(a => known.includes(a))) return;
  lastAddressTry = Date.now();
  try {
    await kohda.saveAddresses(c.panelId, open(c.secret, PURPOSE), mine);
    await setSetting(ADDRESSES, { panelId: c.panelId, addresses: [...new Set([...known, ...mine])] }, "system");
  } catch (error) {
    logger.warn("kohda-connect: sending the Hub's addresses failed", { error: String(error).slice(0, 300) });
  }
}

// ---- Admin › Kohda -------------------------------------------------------------------------------------------------

/** Never the secret. `project` is null when Kohda couldn't say (`problem` has why). */
export async function status() {
  const [c, audience, sent] = await Promise.all([connection(), audienceNow(), getSetting<Sent | null>(PACK, null)]);
  const base = { configured: Boolean(config.kohda.appUrl), canConnect: Boolean(config.kohda.connectKey), audience };
  if (!c) return { ...base, connection: null, project: null, problem: null, skills: null };
  let project: kohda.AppStatus | null = null;
  let problem: string | null = null;
  try {
    project = await kohda.appStatus(c.panelId, open(c.secret, PURPOSE));
  } catch (error) {
    problem = error instanceof HttpError ? error.message : "The saved key can't be read. Connect Kohda again.";
  }
  const mine = sent?.panelId === c.panelId ? sent : null;
  return {
    ...base, project, problem,
    connection: { workspace: c.workspace, connectedAt: c.connectedAt, connectedBy: c.connectedBy },
    skills: { count: Object.keys(pack.skills).length, sentAt: mine?.sentAt ?? null, upToDate: mine?.hash === packHash, changes: project?.status === "ready" ? [] : (mine?.changes ?? []) },
  };
}

/** What people had Kohda change in the last chats, and what they used: Kohda keeps both. */
export async function activity() {
  const c = await connection();
  if (!c) return { connected: false as const, rows: [], usage: null };
  const { actions, usage } = await kohda.appActivity(c.panelId, open(c.secret, PURPOSE), 30);
  return { connected: true as const, rows: actions, usage };
}

// ---- What Kohda may do, and its limits: kept in Kohda, managed here --------------------------------------------------

export const actionsInput = z.object({
  id: z.string().min(1).max(100),
  switches: z.record(z.string().max(500), z.boolean()).default({}),
  allowDeletes: z.boolean().optional(),
  approve: z.boolean().default(false),
}).strict();
const cap = z.number().int().min(1).max(10_000).nullable();
export const settingsInput = z.object({
  messagesPerDay: cap, messagesPerChat: cap,
  webSearch: z.boolean(), webFetch: z.boolean(), sandbox: z.boolean(), voice: z.boolean(), images: z.boolean(),
}).strict();

export async function actions() {
  const c = await connected();
  return kohda.appActions(c.panelId, open(c.secret, PURPOSE));
}

export async function saveActions(actor: AuthUser, input: z.infer<typeof actionsInput>) {
  const c = await connected();
  const saved = await kohda.saveActions(c.panelId, open(c.secret, PURPOSE), input);
  logger.info("kohda-connect: actions saved", { by: actor.email, approved: input.approve, switched: Object.keys(input.switches).length, allowDeletes: input.allowDeletes });
  return saved;
}

export async function chatSettings() {
  const c = await connected();
  return kohda.chatSettings(c.panelId, open(c.secret, PURPOSE));
}

export async function saveChatSettings(actor: AuthUser, input: z.infer<typeof settingsInput>) {
  const c = await connected();
  const saved = await kohda.saveChatSettings(c.panelId, open(c.secret, PURPOSE), input);
  logger.info("kohda-connect: chat settings saved", { by: actor.email, ...input });
  return saved;
}

export async function setAudience(actor: AuthUser, audience: Audience) {
  if (audience !== "off") {
    const c = await connected();
    const project = await kohda.appStatus(c.panelId, open(c.secret, PURPOSE));
    // "review" = an update waits, and the approved skills stay in use.
    if (project.status !== "ready" && project.status !== "review") throw conflict("Review and approve what Kohda may do first, then switch the chat on.");
  }
  await setSetting(AUDIENCE, audience, actor.email);
  logger.info("kohda-connect: audience", { by: actor.email, audience });
  return status();
}

// ---- The chat ------------------------------------------------------------------------------------------------------

/** Which chat this person gets. Never standalone Kohda in a "View as" tab: it would talk as the admin's own page. */
export async function chatFor(user: AuthUser, viewing: boolean) {
  const [c, audience] = await Promise.all([connection(), audienceNow()]);
  return !viewing && c && maySee(audience, user) ? { chat: "standalone" as const, panelId: c.panelId, script: c.script } : { chat: "hub" as const };
}

/** Who is signed in, for Kohda, in a 10-minute token. */
export async function tokenFor(user: AuthUser, viewing: boolean) {
  const [c, audience] = await Promise.all([connection(), audienceNow()]);
  if (viewing || !c || !maySee(audience, user)) throw forbidden("Kohda's new chat isn't on for you.");
  await Promise.all([syncIfChanged(c), shareAddresses(c)]);
  return { token: signUser(open(c.secret, PURPOSE), c.panelId, user) };
}

// ---- Slack ---------------------------------------------------------------------------------------------------------
// Kohda's bot answers the Hub's people in Slack. An admin adds it here; what it looks up and changes goes through the
// Hub's API as the person, with a short sign-in (there is no open page of theirs to act from).

const SLACK_PAGE = "/admin-panel/kohda";
export const teamInput = z.string().regex(/^[TE][A-Z0-9]{4,20}$/, "Unknown Slack workspace.");

export async function slack() {
  const c = await connected();
  await syncIfChanged(c); // Kohda can only answer in Slack once it has the files that say how
  return kohda.slackTeams(c.panelId, open(c.secret, PURPOSE));
}

export async function addToSlack(actor: AuthUser) {
  const c = await connected();
  logger.info("kohda-connect: add to Slack started", { by: actor.email });
  return kohda.startSlack(c.panelId, open(c.secret, PURPOSE), SLACK_PAGE);
}

export async function welcomeSlack(team: string) {
  const c = await connected();
  return kohda.welcomeSlack(c.panelId, open(c.secret, PURPOSE), team);
}

export async function removeSlack(actor: AuthUser, team: string) {
  const c = await connected();
  await kohda.removeSlack(c.panelId, open(c.secret, PURPOSE), team);
  logger.info("kohda-connect: removed from Slack", { by: actor.email, team });
  return slack();
}

// ---- Settings › App connections › Slack: an admin's own account. Kohda keeps the access and uses it as them.

const MY_SLACK = "/settings?app=slack"; // Kohda adds &slack=connected · cancelled · other-team · expired · failed
const asPerson = (user: AuthUser): kohda.Person => ({ id: user.id, email: user.email.toLowerCase(), name: user.name, role: user.role });

/** `on`: Kohda is connected to the Hub and switched on for them. `workspaces`: the ones an admin added, by name. */
export async function mySlack(user: AuthUser) {
  const [c, audience] = await Promise.all([connection(), audienceNow()]);
  if (!c || !maySee(audience, user)) return { on: false, available: false, workspaces: [], connection: null };
  const mine = await kohda.ownSlack(c.panelId, open(c.secret, PURPOSE), asPerson(user));
  return { on: true, ...mine, available: mine.available && user.role === "admin" }; // connecting is for admins; others can still disconnect
}

export async function connectMySlack(user: AuthUser) {
  if (user.role !== "admin") throw forbidden("Only admins can connect Slack. You can talk to Kohda in Slack without it.");
  const [c, audience] = await Promise.all([connected(), audienceNow()]);
  if (!maySee(audience, user)) throw forbidden("Kohda isn't switched on for you yet. Ask an admin.");
  return kohda.startOwnSlack(c.panelId, open(c.secret, PURPOSE), { ...asPerson(user), back: MY_SLACK });
}

export async function disconnectMySlack(user: AuthUser) {
  const c = await connected();
  await kohda.endOwnSlack(c.panelId, open(c.secret, PURPOSE), asPerson(user));
  return mySlack(user);
}

// ---- A key they saved in Settings (Lob), for Kohda too: lob-connections/lob-connection.kohda.ts

/** The project that may have this person's keys, or null: Kohda isn't connected, or not on for them. */
export async function panelFor(user: AuthUser): Promise<string | null> {
  const [c, audience] = await Promise.all([connection(), audienceNow()]);
  return c && maySee(audience, user) ? c.panelId : null;
}
export async function handKey(user: AuthUser, service: "lob", keys: { key: string; second?: string }) {
  const c = await connected();
  await kohda.giveKey(c.panelId, open(c.secret, PURPOSE), service, { ...asPerson(user), ...keys });
}
export async function forgetKey(user: AuthUser, service: "lob") {
  const c = await connected();
  await kohda.dropKey(c.panelId, open(c.secret, PURPOSE), service, asPerson(user));
}

// The Hub's own messages in Slack (Coding desk threads, the morning report) go out as this bot too: slack/slack.team.ts.
let teams: { panelId: string; ids: string[]; until: number } | null = null;

/** The Slack workspaces Kohda's bot is in. */
export async function slackTeamIds(): Promise<string[]> {
  const c = await connection();
  if (!c) return [];
  if (teams?.panelId !== c.panelId || teams.until < Date.now()) {
    const { workspaces } = await kohda.slackTeams(c.panelId, open(c.secret, PURPOSE));
    teams = { panelId: c.panelId, ids: workspaces.map(w => w.teamId), until: Date.now() + 60_000 };
  }
  return teams.ids;
}

export async function slackCall(team: string, method: string, body: unknown, form: boolean) {
  const c = await connected();
  return kohda.slackCall(c.panelId, open(c.secret, PURPOSE), team, { method, body, form });
}

export async function slackFile(team: string, url: string) {
  const c = await connected();
  return kohda.slackFile(c.panelId, open(c.secret, PURPOSE), team, url);
}

/** What Kohda's server signs its calls with. */
export async function secretForServer(): Promise<string | null> {
  const c = await connection();
  return c ? open(c.secret, PURPOSE) : null;
}

/** Those of these addresses the new chat is on for: Slack follows the same switch as the Hub's pages. */
export async function peopleFor(emails: string[]): Promise<AuthUser[]> {
  const audience = await audienceNow();
  if (audience === "off" || !emails.length) return [];
  return (await findActiveUsersByEmails(emails)).filter(user => maySee(audience, user));
}

export async function openSession(input: { email: string; channel: "slack_dm" | "slack_channel"; team: string }) {
  const [user] = await peopleFor([input.email]);
  if (!user) throw forbidden("Kohda's new chat isn't on for them.");
  const ctx = await getAuth("hub").$context;
  const session = await ctx.internalAdapter.createSession(user.id, true, { expiresAt: new Date(Date.now() + SESSION_MS), userAgent: "Kohda in Slack" }, true);
  // The second cookie keeps Better Auth from renewing it to a sign-in of normal length on its first use.
  const { sessionToken, dontRememberToken } = ctx.authCookies;
  const cookies = await Promise.all([
    serializeSignedCookie(sessionToken.name, session.token, ctx.secret, sessionToken.attributes),
    serializeSignedCookie(dontRememberToken.name, "true", ctx.secret, dontRememberToken.attributes),
  ]);
  const cookie = cookies.map(c => c.split(";")[0]!).join("; ");
  return {
    id: seal(session.token, SESSION),
    // Where it's asked, for the Hub's own checks too (a connect link is never made in a shared channel).
    headers: { cookie, "x-hub-channel": input.channel, ...(input.team ? { "x-hub-slack-team": input.team } : {}) },
  };
}

/** Only a sign-in made above: the id is sealed. */
export async function endSession(id: string): Promise<void> {
  let token: string;
  try {
    token = open(id, SESSION);
  } catch {
    throw badRequest("Unknown sign-in.");
  }
  const ctx = await getAuth("hub").$context;
  await ctx.internalAdapter.deleteSession(token);
}
