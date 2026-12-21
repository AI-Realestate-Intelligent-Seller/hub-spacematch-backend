// GitHub, one connection per admin. Each admin presses Connect in Settings › App connections, approves the Hub on GitHub
// with their own account, and comes back connected. Their token (encrypted) reaches every repository their GitHub
// account can: their own, ones shared with them, and their organizations' (an organization that restricts
// third-party apps must approve the Hub once). Admins only ever see and change their own connection.
// Meant for Kohda and the Coding desk to work in that admin's repositories (githubTokenFor); nothing uses it yet.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { HttpError, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { open, seal } from "../../utils/secret-box.js";
import { GITHUB_SCOPES, GithubError, authorizeUrl, exchangeCode, githubGet, revokeGrant } from "./github.client.js";
import { type GithubConnection, githubConnections } from "./github.model.js";

const TOKEN = "github-access-token";
const STATE_TTL_MS = 10 * 60_000;
const MAX_REPO_PAGES = 10; // 1,000 repositories, most recently pushed first

const db = () => getOrm();
const ready = () => config.github.isConfigured && Boolean(config.auth.secret);

function requireConfigured() {
  if (!ready()) throw serviceUnavailable("GitHub isn't set up on this Hub yet (GITHUB_OAUTH_CLIENT_ID / GITHUB_OAUTH_CLIENT_SECRET).");
}

async function connectionOf(userId: string): Promise<GithubConnection | null> {
  const [row] = await db().select().from(githubConnections).where(eq(githubConnections.userId, userId)).limit(1);
  return row ?? null;
}

const scopesOf = (scope: string) => scope.split(/[\s,]+/).filter(Boolean);

/** What Settings shows. Never the token. */
function view(c: GithubConnection) {
  const granted = scopesOf(c.scope);
  return {
    login: c.login,
    name: c.name,
    avatarUrl: c.avatarUrl,
    profileUrl: `https://github.com/${c.login}`,
    scopes: granted,
    missingScopes: GITHUB_SCOPES.filter(s => !granted.includes(s)),
    connectedAt: c.connectedAt,
    needsReconnect: c.needsReconnect,
    lastError: c.lastError,
  };
}

/** The signed-in admin's own connection. */
export async function status(actor: AuthUser) {
  const c = await connectionOf(actor.id);
  return { configured: ready(), connection: c ? view(c) : null };
}

// ---- Connect (OAuth) -------------------------------------------------------------------------------

/** `state` = signed {user, expiry, nonce}: the callback must come back to the same signed-in admin. */
export function signState(userId: string, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ u: userId, e: now + STATE_TTL_MS, n: randomBytes(12).toString("base64url") })).toString("base64url");
  return `${payload}.${mac(payload)}`;
}

function mac(payload: string) {
  return createHmac("sha256", config.auth.secret!).update(`github:v1:${payload}`).digest("base64url");
}

export function checkState(state: unknown, userId: string, now = Date.now()) {
  if (typeof state !== "string") return false;
  const [payload, given] = state.split(".");
  if (!payload || !given) return false;
  const expected = Buffer.from(mac(payload));
  const actual = Buffer.from(given);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: string; e?: number };
    return v.u === userId && typeof v.e === "number" && v.e > now;
  } catch {
    return false;
  }
}

/** GitHub's approval page for this admin (the browser goes there). */
export function connectUrl(actor: AuthUser) {
  requireConfigured();
  return { url: authorizeUrl(signState(actor.id)) };
}

/** GitHub sends the admin back here. Returns where to send the browser next (Settings › App connections, with a result). */
export async function handleCallback(actor: AuthUser, query: Record<string, unknown>): Promise<string> {
  const back = (result: string) => `${config.appUrl}/settings?app=github&github=${result}`;
  if (!ready()) return back("not-configured");
  if (!checkState(query.state, actor.id)) return back("expired");
  if (query.error || typeof query.code !== "string") return back("cancelled");
  try {
    const { accessToken, scope } = await exchangeCode(query.code);
    const { data: me } = await githubGet<{ id: number; login: string; name: string | null; avatar_url: string | null }>(accessToken, "/user");
    const old = await connectionOf(actor.id);
    const values = {
      email: actor.email.toLowerCase(),
      accessToken: seal(accessToken, TOKEN),
      scope,
      githubUserId: me.id,
      login: me.login,
      name: me.name,
      avatarUrl: me.avatar_url,
      needsReconnect: false,
      lastError: null,
      connectedAt: new Date(),
    };
    await db().insert(githubConnections).values({ id: newId(), userId: actor.id, ...values })
      .onConflictDoUpdate({ target: githubConnections.userId, set: values });
    // This admin switched to another GitHub account: end the old account's grant so it isn't left behind.
    if (old && old.githubUserId !== me.id) await endGrant(old);
    logger.info("github: connected", { by: actor.email, login: me.login, scope });
    return back("connected");
  } catch (e) {
    logger.warn("github: connect failed", { user: actor.email, error: String(e).slice(0, 300) });
    return back("failed");
  }
}

/** Ends the Hub's grant on c's GitHub account. GitHub has one grant per account, so it's kept while another admin's
 *  connection uses the same account (revoking it would cut them off too). */
async function endGrant(c: GithubConnection) {
  if (!config.github.isConfigured) return;
  const [shared] = await db().select({ id: githubConnections.id }).from(githubConnections)
    .where(and(eq(githubConnections.githubUserId, c.githubUserId), ne(githubConnections.userId, c.userId))).limit(1);
  if (shared) return;
  try {
    await revokeGrant(open(c.accessToken, TOKEN));
  } catch (e) {
    logger.warn("github: revoking the old grant failed", { login: c.login, error: String(e).slice(0, 200) });
  }
}

/** Ends this admin's access at GitHub and forgets their token. Other admins' connections stay. */
export async function disconnect(actor: AuthUser) {
  const c = await connectionOf(actor.id);
  if (c) {
    await endGrant(c);
    await db().delete(githubConnections).where(eq(githubConnections.id, c.id));
    logger.info("github: disconnected", { by: actor.email, login: c.login });
  }
  return status(actor);
}

/** For Kohda and the Coding desk later: this admin's GitHub token, or null when they haven't connected (or must
 *  reconnect). Never send it to a browser. */
export async function githubTokenFor(userId: string): Promise<string | null> {
  const c = await connectionOf(userId);
  return c && !c.needsReconnect ? open(c.accessToken, TOKEN) : null;
}

// ---- What the connection reaches -------------------------------------------------------------------

type ApiRepo = {
  full_name: string; private: boolean; archived: boolean; html_url: string; pushed_at: string | null;
  owner: { login: string }; permissions?: { admin?: boolean; push?: boolean; pull?: boolean };
};

/** The admin's connected account: its organizations and repositories (most recently pushed first). */
export async function reach(actor: AuthUser) {
  const c = await connectionOf(actor.id);
  if (!c) throw new HttpError(409, "not_connected", "Connect GitHub first.");
  const token = open(c.accessToken, TOKEN);
  try {
    const { data: orgs } = await githubGet<{ login: string }[]>(token, "/user/orgs?per_page=100");
    const repos: ApiRepo[] = [];
    let truncated = false;
    for (let page = 1; page <= MAX_REPO_PAGES; page++) {
      const { data, next } = await githubGet<ApiRepo[]>(token,
        `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
      repos.push(...data);
      if (!next) break;
      if (page === MAX_REPO_PAGES) truncated = true;
    }
    if (c.lastError || c.needsReconnect) await mark(c.id, null, false);
    return {
      organizations: orgs.map(o => o.login),
      truncated,
      repositories: repos.map(r => ({
        fullName: r.full_name,
        owner: r.owner.login,
        private: r.private,
        archived: r.archived,
        url: r.html_url,
        pushedAt: r.pushed_at,
        access: r.permissions?.admin ? "admin" : r.permissions?.push ? "write" : "read",
      })),
    };
  } catch (e) {
    if (e instanceof GithubError) {
      await mark(c.id, e.message, e.isAuth);
      throw new HttpError(e.isAuth ? 409 : 502, e.isAuth ? "github_reconnect" : "github_failed", e.message);
    }
    throw e;
  }
}

async function mark(id: string, lastError: string | null, needsReconnect: boolean) {
  await db().update(githubConnections).set({ lastError, needsReconnect }).where(eq(githubConnections.id, id));
}
