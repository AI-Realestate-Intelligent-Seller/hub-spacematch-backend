// "Set up your tools" checklist on Home: the daily tools the agent has logged in to once on this phone.
// One list of tool names per user, kept in app_settings (was toolSetup.ts + hubSettings in Convex).
import type { AuthUser } from "../../types/auth.js";
import { getSetting, setSetting } from "../settings/setting.service.js";

const MAX_TOOLS = 30;
const key = (email: string) => `toolsetup:${email.toLowerCase()}`;

/** The tool names this user has ticked. */
export async function mine(actor: AuthUser): Promise<string[]> {
  const value = await getSetting<unknown>(key(actor.email), []);
  return Array.isArray(value) ? value.filter((t): t is string => typeof t === "string") : [];
}

/** Ticks or unticks one tool; returns the new list. */
export async function toggle(actor: AuthUser, tool: string, done: boolean): Promise<string[]> {
  const cur = new Set(await mine(actor));
  if (done) cur.add(tool);
  else cur.delete(tool);
  const next = [...cur].slice(0, MAX_TOOLS);
  await setSetting(key(actor.email), next, actor.email.toLowerCase());
  return next;
}
