// Which Slack workspace the current work is for, and its bot token.
//
// Each event, button click and background update runs inside withTeam(teamId, …); slack.client.ts then calls Slack
// with that workspace's token, so the rest of the Slack code doesn't pass tokens around. Tokens come from
// slack_workspaces ("Add to Slack", sealed) or, for the workspace connected by hand, SLACK_BOT_TOKEN.
import { AsyncLocalStorage } from "node:async_hooks";
import { eq } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { open, seal } from "../../utils/secret-box.js";
import { slackWorkspaces } from "./slack.model.js";

const PURPOSE = "slack-bot-token";
const CACHE_MS = 5 * 60_000;
const store = new AsyncLocalStorage<{ teamId: string | null }>();
const cache = new Map<string, { token: string | null; until: number }>();

/** Runs `run` for this workspace (null: the one connected by hand). */
export const withTeam = <T>(teamId: string | null | undefined, run: () => Promise<T>) => store.run({ teamId: teamId || null }, run);
export const currentTeam = () => store.getStore()?.teamId ?? null;

export const sealToken = (token: string) => seal(token, PURPOSE);
export const forgetTeam = (teamId: string) => void cache.delete(teamId);

/** A connected workspace's token (null if it isn't connected with "Add to Slack"). */
async function savedToken(teamId: string): Promise<string | null> {
  const hit = cache.get(teamId);
  if (hit && hit.until > Date.now()) return hit.token;
  const [row] = await getOrm().select({ botToken: slackWorkspaces.botToken }).from(slackWorkspaces).where(eq(slackWorkspaces.teamId, teamId));
  let token: string | null = null;
  try {
    token = row ? open(row.botToken, PURPOSE) : null;
  } catch {
    token = null; // sealed with an older AUTH_SECRET: the workspace has to be connected again
  }
  cache.set(teamId, { token, until: Date.now() + CACHE_MS });
  return token;
}

/** The token for the current workspace: its own, else the one set by hand. */
export async function currentToken(): Promise<string | null> {
  const teamId = currentTeam();
  return (teamId ? await savedToken(teamId) : null) ?? config.slack.botToken ?? null;
}

/** Every token the bot can use, for work that isn't tied to one workspace (a DM by email). Hand-set first. */
export async function allTeams(): Promise<(string | null)[]> {
  const rows = await getOrm().select({ teamId: slackWorkspaces.teamId }).from(slackWorkspaces);
  return [...(config.slack.botToken ? [null] : []), ...rows.map(r => r.teamId)];
}
