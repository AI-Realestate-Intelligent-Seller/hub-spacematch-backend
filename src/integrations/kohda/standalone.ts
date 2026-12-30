// Standalone Kohda's API for a connected app (kohda/docs/standalone-app-pack.md). Its web address also serves its API
// under /api. The older Hub-only Kohda is modules/assistant/kohda.client.ts.
import { config } from "../../config/index.js";
import { HttpError, serviceUnavailable } from "../../utils/http-error.js";

export type Pack = { agent: string; skills: Record<string, string>; theme: string };
export type Credentials = { panelId: string; secret: string; workspace: string; script: string; manageUrl: string };
export type AppStatus = {
  name: string; status: "onboarding" | "draft" | "review" | "ready" | "failed"; enabled: boolean;
  skills: number; actions: number; packAt: string | null; manageUrl: string;
};
export type AppAction = {
  id: string; userName: string; userEmail: string; label: string; summary: string; fields: [string, string][];
  inApp: boolean; status: string; result: string | null; createdAt: string; decidedAt: string | null;
};
export type AppActivity = {
  actions: AppAction[];
  usage: {
    days: number; model: string; enabled: boolean;
    people: { name: string; email: string; questions: number; input: number; output: number; cacheRead: number; cacheWrite: number; searches: number; cost: number | null }[];
    totals: { questions: number; actionsRun: number; cost: number | null };
  };
};
export type Actions = {
  id: string | null; approved: boolean; first: boolean; changes: string[]; allowDeletes: boolean;
  actions: { key: string; method: string; path: string; skill: string; blocked: boolean; roles: string[]; on: boolean }[];
};
export type ChatSettings = {
  messagesPerDay: number | null; messagesPerChat: number | null;
  webSearch: boolean; webFetch: boolean; sandbox: boolean; voice: boolean; images: boolean;
};
export type SlackTeams = {
  canConnect: boolean; ready: boolean;
  workspaces: { teamId: string; teamName: string; welcomed: number | null; createdAt: string | null }[];
};
export type PackResult = { status: "ready" | "review"; changes: string[]; unchanged: boolean };

export function kohdaAppUrl(): string {
  if (!config.kohda.appUrl) throw serviceUnavailable("Standalone Kohda isn't set up on this Hub yet (KOHDA_APP_URL).");
  return config.kohda.appUrl;
}

type Options = { secret?: string; body?: unknown; timeoutMs?: number };

async function send(method: "GET" | "POST" | "PUT" | "DELETE", path: string, options: Options): Promise<Response> {
  try {
    return await fetch(`${kohdaAppUrl()}/api${path}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(options.secret ? { Authorization: `Bearer ${options.secret}` } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "kohda_unreachable", "Kohda isn't reachable right now. Try again in a minute.");
  }
}

async function call<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, options: Options = {}): Promise<T> {
  const res = await send(method, path, options);
  const data = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
  // Never a 401 to the browser: that would look like the person's own sign-in ended.
  if (!res.ok || !data) throw new HttpError([400, 409].includes(res.status) ? res.status : res.status === 401 ? 409 : 502, data?.error?.code ?? "kohda_failed", data?.error?.message ?? "Kohda couldn't do that just now. Try again.");
  return data;
}

const app = (panelId: string) => `/apps/${encodeURIComponent(panelId)}`;
export const connectApp = (key: string, body: { name: string; appUrl: string; adminEmail: string; adminName: string; panelId?: string }) => call<Credentials>("POST", "/apps/connect", { secret: key, body });
/** Every address the Hub is opened on: Kohda's chat refuses any it doesn't know. Only adds. */
export const saveAddresses = (panelId: string, secret: string, addresses: string[]) =>
  call<{ addresses: string[] }>("PUT", `${app(panelId)}/addresses`, { secret, body: { addresses }, timeoutMs: 10_000 });
export const appActions = (panelId: string, secret: string) => call<Actions>("GET", `${app(panelId)}/actions`, { secret });
export const saveActions = (panelId: string, secret: string, body: { id: string; switches: Record<string, boolean>; allowDeletes?: boolean; approve: boolean }) =>
  call<Actions>("PUT", `${app(panelId)}/actions`, { secret, body });
type SettingsAnswer = { settings: ChatSettings; workspace: ChatSettings };
export const chatSettings = (panelId: string, secret: string) => call<SettingsAnswer>("GET", `${app(panelId)}/settings`, { secret });
export const saveChatSettings = (panelId: string, secret: string, body: ChatSettings) => call<SettingsAnswer>("PUT", `${app(panelId)}/settings`, { secret, body });
export const sendPack = (panelId: string, secret: string, pack: Pack) => call<PackResult>("POST", `/apps/${encodeURIComponent(panelId)}/pack`, { secret, body: pack });
export const appActivity = (panelId: string, secret: string, days: number) => call<AppActivity>("GET", `/apps/${encodeURIComponent(panelId)}/activity?days=${days}`, { secret });
export const appStatus = (panelId: string, secret: string) => call<AppStatus>("GET", `/apps/${encodeURIComponent(panelId)}`, { secret });
export const slackTeams = (panelId: string, secret: string) => call<SlackTeams>("GET", `${app(panelId)}/slack`, { secret });
export const startSlack = (panelId: string, secret: string, back: string) => call<{ url: string }>("POST", `${app(panelId)}/slack/start`, { secret, body: { back } });
export const welcomeSlack = (panelId: string, secret: string, team: string) =>
  call<{ sent: number }>("POST", `${app(panelId)}/slack/${encodeURIComponent(team)}/welcome`, { secret, timeoutMs: 120_000 }); // one message a person
export const removeSlack = (panelId: string, secret: string, team: string) => call<{ removed: boolean }>("DELETE", `${app(panelId)}/slack/${encodeURIComponent(team)}`, { secret });

/** One of the Hub's people and their own Slack account, in a Slack workspace an admin added Kohda to. */
export type Person = { id: string; email: string; name: string; role: string };
export type OwnSlack = { available: boolean; workspaces: string[]; connection: { account: string; connectedAt: string; reconnect: boolean } | null };
export const ownSlack = (panelId: string, secret: string, body: Person) => call<OwnSlack>("POST", `${app(panelId)}/slack/person/status`, { secret, body });
export const startOwnSlack = (panelId: string, secret: string, body: Person & { back: string }) => call<{ url: string }>("POST", `${app(panelId)}/slack/person/start`, { secret, body });
export const endOwnSlack = (panelId: string, secret: string, body: Person) => call<OwnSlack>("POST", `${app(panelId)}/slack/person/disconnect`, { secret, body });

/** A key this person saved in the Hub (Lob: `key` the test one, `second` the live one), so Kohda can use it as them. */
export const giveKey = (panelId: string, secret: string, service: string, body: Person & { key: string; second?: string }) =>
  call<{ account: string }>("POST", `${app(panelId)}/keys/${service}/connect`, { secret, body, timeoutMs: 15_000 });
export const dropKey = (panelId: string, secret: string, service: string, body: Person) => call<{ removed: boolean }>("POST", `${app(panelId)}/keys/${service}/disconnect`, { secret, body, timeoutMs: 15_000 });

/** One Slack call as Kohda's bot. The answer is Slack's own ({ ok, error, … }). Kohda allows only a few methods. */
export const slackCall = (panelId: string, secret: string, team: string, body: { method: string; body: unknown; form: boolean }) =>
  call<Record<string, unknown> & { ok: boolean; error?: string }>("POST", `${app(panelId)}/slack/${encodeURIComponent(team)}/call`, { secret, body, timeoutMs: 15_000 });
/** A file someone posted to the bot, or null. */
export async function slackFile(panelId: string, secret: string, team: string, url: string): Promise<Buffer | null> {
  const res = await send("POST", `${app(panelId)}/slack/${encodeURIComponent(team)}/file`, { secret, body: { url } });
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}
