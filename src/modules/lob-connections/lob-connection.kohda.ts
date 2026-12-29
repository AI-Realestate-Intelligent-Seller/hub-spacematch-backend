// One Lob connection for the Hub and Kohda: the keys a person saves in Settings also go to Kohda (server to server), so it
// can make a proof, or mail a card or letter for them after Confirm. Disconnecting removes them there too. The Hub's own
// mailings never depend on this: when Kohda can't be reached, it's tried again when they open Settings or the chat.
import { eq } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { logger } from "../../utils/logger.js";
import { open } from "../../utils/secret-box.js";
import { forgetKey, handKey, panelFor } from "../kohda-connect/kohda-connect.service.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { lobConnections } from "./lob-connection.model.js";
import { PURPOSE } from "./lob-connection.service.js";

/** off: Kohda isn't on for them, or there is nothing to share · on: it has the keys · failed: not yet · leaving: they
 * disconnected, and Kohda couldn't be told yet. */
export type InKohda = "off" | "on" | "failed" | "leaving";
/** What Kohda has. Written before it's sent (done: false), so a disconnect always knows there may be something to remove. */
type Sent = { panelId: string; connectedAt: number; live: boolean; done: boolean };

const RETRY_MS = 5 * 60_000;
const tried = new Map<string, number>();

export async function shareWithKohda(user: AuthUser): Promise<InKohda> {
  const setting = `kohda:lob:${user.id}`;
  const [[c], sent, panelId] = await Promise.all([
    getOrm().select().from(lobConnections).where(eq(lobConnections.email, user.email.toLowerCase())).limit(1),
    getSetting<Sent | false>(setting, false), panelFor(user),
  ]);
  if (!c && !sent) return "off";
  if (c && !panelId) return "off";
  const live = Boolean(c?.liveKey && config.lob.ownLive);
  if (c && sent && sent.done && sent.panelId === panelId && sent.connectedAt === c.connectedAt.getTime() && sent.live === live) return "on";
  tried.set(user.id, Date.now());
  try {
    if (!c) {
      await forgetKey(user, "lob");
      await setSetting(setting, false, user.email);
      return "off";
    }
    const now: Sent = { panelId: panelId!, connectedAt: c.connectedAt.getTime(), live, done: false };
    await setSetting(setting, now, user.email);
    await handKey(user, "lob", { key: open(c.testKey, PURPOSE), ...(live ? { second: open(c.liveKey!, PURPOSE) } : {}) });
    await setSetting(setting, { ...now, done: true }, user.email);
    return "on";
  } catch (error) {
    logger.warn("lob: sharing the connection with Kohda failed", { user: user.id, removing: !c, error: String(error).slice(0, 200) });
    return c ? "failed" : "leaving";
  }
}

/** When they open Kohda's chat: covers someone who connected Lob before Kohda was on for them. Never keeps them waiting twice. */
export async function shareIfNeeded(user: AuthUser): Promise<void> {
  if (Date.now() - (tried.get(user.id) ?? 0) < RETRY_MS) return;
  await shareWithKohda(user).catch(error => logger.warn("lob: couldn't check what Kohda has", { error: String(error).slice(0, 200) }));
}
