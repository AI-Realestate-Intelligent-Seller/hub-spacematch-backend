// A draft mailing to one home (hot sheet: the owner of a home that came off the market). It opens in Postcards, where
// the usual proof, payment and approval still apply. Nothing is mailed or charged here.
import { and, eq, like, sql } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { can } from "../../shared/permissions.js";
import type { AuthUser } from "../../types/auth.js";
import { forbidden } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { mailCampaigns, mailHouseholds } from "./mailer.model.js";
import { newCode } from "./mailer.repository.js";

const ALIASES: Record<string, string> = {
  north: "n", south: "s", east: "e", west: "w", street: "st", avenue: "ave", road: "rd", boulevard: "blvd", drive: "dr", lane: "ln", court: "ct",
  place: "pl", terrace: "ter", parkway: "pkwy", circle: "cir", apartment: "unit", apt: "unit", suite: "unit",
};
export const streetKey = (s: string) =>
  s.toLowerCase().replace(/#/g, " unit ").replace(/[^a-z0-9 ]/g, " ").trim().split(/\s+/).map(w => ALIASES[w] ?? w).join(" ").replace(/unit unit/g, "unit");

export async function draftOneHome(actor: AuthUser, agent: { email: string; name: string }, home: { street: string; city: string; state: string; zip: string }) {
  if (agent.email !== actor.email.toLowerCase() && !can(actor, "mailers.manage")) throw forbidden("You can only make postcards for yourself.");
  const key = streetKey(home.street);
  return getOrm().transaction(async tx => {
    // One postcard per home and agent, also when the button is pressed twice.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${agent.email}|${key}|${home.zip.slice(0, 5)}`}))`);
    const rows = await tx.select({ c: mailCampaigns, h: mailHouseholds }).from(mailHouseholds)
      .innerJoin(mailCampaigns, eq(mailCampaigns.id, mailHouseholds.campaignId))
      .where(and(eq(mailCampaigns.agentEmail, agent.email), like(mailHouseholds.propAddr, `${home.street.split(" ")[0]!.replace(/[%_\\]/g, "")} %`)));
    const same = rows.filter(({ h }) => {
      const zip = h.propAddr.match(/\b\d{5}(?=(-\d{4})?$)/)?.[0] ?? (streetKey(h.mailAddr) === key ? h.mailZip.slice(0, 5) : undefined);
      return streetKey(h.propAddr.split(",")[0]!) === key && zip === home.zip.slice(0, 5);
    });
    const mailed = same.find(({ c, h }) => !h.lobError && (h.lobId ? c.lobMode === "live" : c.status === "mailed"));
    const old = mailed ?? same.find(({ c }) => c.households === 1);
    if (old) return { campaignId: old.c.id, reused: true, sentOn: mailed ? (mailed.c.mailedOn ?? mailed.c.lobApprovedAt?.toISOString().slice(0, 10) ?? null) : null };

    const campaignId = newId();
    await tx.insert(mailCampaigns).values({
      id: campaignId, name: `Home value · ${home.street}`.slice(0, 80), design: "value", households: 1,
      agentEmail: agent.email, agentName: agent.name, createdByEmail: actor.email.toLowerCase(),
    });
    await tx.insert(mailHouseholds).values({
      id: newId(), campaignId, code: newCode(), nameLine: "Current Resident", who: "Current Resident",
      mailAddr: home.street, mailCity: home.city, mailState: home.state, mailZip: home.zip,
      propAddr: `${home.street}, ${home.city}, ${home.state} ${home.zip}`, propShort: home.street,
    });
    return { campaignId, reused: false, sentOn: null };
  });
}
