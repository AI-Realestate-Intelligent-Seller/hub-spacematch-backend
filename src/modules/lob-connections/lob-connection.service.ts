// Settings › App connections › Lob: each person's own Lob account. A mailing is tied to one account when it's built
// (mail_campaigns.lob_account): "own" = its agent's, null = the office's. It never moves to the other one, so nobody pays
// for a mailing they didn't agree to. On their own account Lob bills the agent, the Hub charges nothing for the cards, and
// only the agent can start the mailing.
import { eq } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { checkLobKey, lobKey } from "../../integrations/lob/lob.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { open, seal } from "../../utils/secret-box.js";
import type { MailCampaign } from "../mailers/mailer.model.js";
import { lobConnections, type LobConnection } from "./lob-connection.model.js";

export const PURPOSE = "lob-api-key";
const hint = (key: string) => `••••${key.slice(-4)}`;
type Mode = "test" | "live";
type Keyed = Pick<MailCampaign, "lobAccount" | "agentEmail">;

async function connectionOf(email: string): Promise<LobConnection | null> {
  const [row] = await getOrm().select().from(lobConnections).where(eq(lobConnections.email, email.toLowerCase())).limit(1);
  return row ?? null;
}

const modeOf = (c: LobConnection): Mode => (c.liveKey && config.lob.ownLive ? "live" : "test");

/** What the Settings row shows. Never the keys. */
const view = (c: LobConnection) => ({ mode: modeOf(c), testHint: c.testHint, liveHint: c.liveHint, connectedAt: c.connectedAt });

export async function mine(actor: AuthUser) {
  const c = await connectionOf(actor.email);
  return { connection: c ? view(c) : null };
}

/** The two keys as pasted: a test one is needed for proofs, a live one for real mail. A readable error, or null. */
export function keyProblem(testKey: string, liveKey: string): string | null {
  if (/_pub_/.test(testKey) || /_pub_/.test(liveKey)) return "That's a publishable key. Copy the secret key instead (Lob › Settings › API Keys).";
  if (!/^test_\w{10,}$/.test(testKey)) return "The test key starts with test_. Copy the whole secret key from Lob › Settings › API Keys.";
  if (liveKey && !/^live_\w{10,}$/.test(liveKey)) return "The live key starts with live_. Copy the whole secret key from Lob › Settings › API Keys.";
  return null;
}

/** Checks both keys with Lob (a free lookup) and saves them encrypted. Connecting again replaces them. */
export async function connect(actor: AuthUser, input: { testKey: string; liveKey?: string }) {
  if (actor.role === "guest") throw badRequest("Guests can't connect Lob.");
  const testKey = input.testKey.trim();
  const liveKey = input.liveKey?.trim() ?? "";
  const problem = keyProblem(testKey, liveKey);
  if (problem) throw badRequest(problem);
  for (const [name, key] of [["test", testKey], ["live", liveKey]] as const) {
    const refused = key ? await checkLobKey(key) : null;
    if (refused) throw badRequest(refused === "refused" ? `Lob didn't accept the ${name} key. Copy it again and paste the whole key.` : "Couldn't reach Lob. Try again in a minute.");
  }
  const values = {
    userId: actor.id, testKey: seal(testKey, PURPOSE), testHint: hint(testKey),
    liveKey: liveKey ? seal(liveKey, PURPOSE) : null, liveHint: liveKey ? hint(liveKey) : null, connectedAt: new Date(),
  };
  const [row] = await getOrm().insert(lobConnections).values({ id: newId(), email: actor.email.toLowerCase(), ...values })
    .onConflictDoUpdate({ target: lobConnections.email, set: values }).returning();
  return { connection: view(row!) };
}

export async function disconnect(actor: AuthUser) {
  await getOrm().delete(lobConnections).where(eq(lobConnections.email, actor.email.toLowerCase()));
  return { connection: null };
}

// ---------- Which account a mailing uses ----------

/** This agent's own Lob ("live" prints and mails for real), or null: their mailings go through the office. */
export async function ownLob(email: string): Promise<{ mode: Mode } | null> {
  const c = await connectionOf(email);
  return c ? { mode: modeOf(c) } : null;
}

/** The key and mode for one mailing, from the account it's tied to. No key: that account isn't connected (any more). */
export async function lobFor(c: Keyed, kind: "proof" | "send"): Promise<{ key?: string; mode: Mode; missing: string }> {
  if (c.lobAccount !== "own") return { key: lobKey(kind), mode: config.lob.mode, missing: "Lob isn't set up on the Hub yet." };
  const own = await connectionOf(c.agentEmail);
  const missing = "The agent's own Lob account isn't connected any more. Connect it again in Settings › App connections, then retry.";
  if (!own) return { mode: "test", missing };
  const mode = modeOf(own);
  return { key: open(kind === "send" && mode === "live" ? own.liveKey! : own.testKey, PURPOSE), mode, missing };
}
