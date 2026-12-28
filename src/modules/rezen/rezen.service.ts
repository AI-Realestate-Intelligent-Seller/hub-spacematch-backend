// reZEN for agents: the agent pastes their own reZEN API key in Settings → App connections; the Hub checks it
// with reZEN and saves it encrypted. Connect, status and disconnect only for now (nothing is copied yet).
import { eq } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { me, RezenError, rezenLabel } from "../../integrations/rezen/rezen.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { seal } from "../../utils/secret-box.js";
import { rezenConnections, type RezenConnection } from "./rezen.model.js";

const PURPOSE = "rezen-api-key";
const emailOf = (u: AuthUser) => u.email.toLowerCase();

/** What the Settings row shows. Never the key itself. */
function view(c: RezenConnection) {
  return { keyHint: c.keyHint, accountLabel: c.accountLabel, connectedAt: c.connectedAt };
}

export async function mine(actor: AuthUser) {
  const [c] = await getOrm().select().from(rezenConnections).where(eq(rezenConnections.email, emailOf(actor))).limit(1);
  return { connection: c ? view(c) : null };
}

/** Checks the key with reZEN (GET /users/me) and saves it encrypted. Re-connecting replaces the old key. */
export async function connect(actor: AuthUser, rawKey: string) {
  if (actor.role === "guest") throw badRequest("Guests can't connect reZEN.");
  const key = rawKey.trim();
  if (key.length < 20 || /\s/.test(key)) {
    throw badRequest("That doesn't look like a reZEN API key. It's a long code you create in reZEN.");
  }
  let who;
  try {
    who = await me(key);
  } catch (e) {
    if (e instanceof RezenError) throw badRequest(e.message);
    throw badRequest("Couldn't reach reZEN. Try again in a minute.");
  }
  const values = { userId: actor.id, apiKey: seal(key, PURPOSE), keyHint: `••••${key.slice(-4)}`, accountLabel: rezenLabel(who), connectedAt: new Date() };
  const [row] = await getOrm()
    .insert(rezenConnections)
    .values({ id: newId(), email: emailOf(actor), ...values })
    .onConflictDoUpdate({ target: rezenConnections.email, set: values })
    .returning();
  return { connection: view(row!) };
}

export async function disconnect(actor: AuthUser) {
  await getOrm().delete(rezenConnections).where(eq(rezenConnections.email, emailOf(actor)));
  return { ok: true };
}
