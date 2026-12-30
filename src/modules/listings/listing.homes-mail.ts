// Homes.com on a listing: reads Homes.com's own emails in the reports mailbox (team@ holds the membership), saves the
// property link and the Live / Popular / Hot tags, and posts an update for the seller. Views and favorites are typed
// by the agent: they are only in the Homes.com member dashboard. Ported from Viktor's convex/homesCom.ts.
import { config } from "../../config/index.js";
import { readReportsMailbox } from "../../integrations/email/reports-mailbox.js";
import { betterHomesLink, homesClickLinks, homesKind, homesPriceCents, homesProperty, type HomesKind, type HomesProperty, homesSubjectAddress, matchHomesListing } from "../../shared/homes-parse.js";
import { logger } from "../../utils/logger.js";
import { setSetting } from "../settings/setting.service.js";
import type { HomesPage, ListingRow } from "./listing.model.js";
import * as repo from "./listing.repository.js";

const SUBJECTS = ["Now Live on Homes.com", "Popular Property", "Hot Property", "3D Tour For"];
const TRACKER = "https://click.email.homes.com/";

const UPDATE: Partial<Record<HomesKind, { title: string; body: string }>> = {
  live: { title: "Live on Homes.com", body: "Your home is on Homes.com. Buyers who ask about it there reach your listing agent directly." },
  popular: { title: "Homes.com: Popular Property", body: "Homes.com tagged your home a Popular Property. It is getting attention faster than similar homes on the site." },
  hot: { title: "Homes.com: Hot Property", body: "Homes.com tagged your home a Hot Property. It is trending faster than similar homes on the site." },
};

/** The tag to show now (Hot beats Popular). */
export function homesTag(p: HomesPage | null): { name: string; at: string } | null {
  if (p?.hotAt) return { name: "Hot Property", at: p.hotAt };
  return p?.popularAt ? { name: "Popular Property", at: p.popularAt } : null;
}

/** Where a click link lands. Only the email's own tracker is opened, never the page behind it. */
async function landing(link: string): Promise<HomesProperty | null> {
  let url = link;
  for (let i = 0; i < 5 && url.startsWith(TRACKER); i++) {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    await res.body?.cancel();
    const next = res.headers.get("location");
    if (!next) return null;
    url = new URL(next, url).toString();
  }
  return homesProperty(url);
}

export async function findProperty(html: string): Promise<HomesProperty | null> {
  for (const link of homesClickLinks(html).slice(0, 8)) {
    const p = await landing(link).catch(() => null);
    if (p) return p;
  }
  return null;
}

export type HomesEmail = { externalId: string; subject: string; text: string; at: number; property: HomesProperty | null };

/** Put one email on its listing. An unmatched one is tried again on later scans, in case the listing is added late. */
export async function ingestHomesEmail(e: HomesEmail, open: ListingRow[]): Promise<"matched" | "unmatched"> {
  const kind = homesKind(e.subject);
  const facts = { subjectAddress: homesSubjectAddress(e.subject), property: e.property, priceCents: homesPriceCents(e.text) };
  const log = { externalId: e.externalId, kind, at: new Date(e.at) };
  const m = matchHomesListing(open, facts);
  if (!m) {
    const note = [facts.subjectAddress, e.property?.url, facts.priceCents && `$${facts.priceCents / 100}`].filter(Boolean).join(" · ").slice(0, 300);
    await repo.saveHomesEmail({ ...log, listingId: null, status: "unmatched", note });
    return "unmatched";
  }
  const at = new Date(e.at).toISOString();
  const r = await repo.changeListing(m.listing.id, l => {
    const link = betterHomesLink(l.links.homes, e.property);
    const url = link ?? l.links.homes;
    const old = l.homesPage;
    return {
      ...(link ? { links: { ...l.links, homes: link } } : {}),
      homesPage: {
        ...old,
        propertyId: homesProperty(url ?? "")?.id ?? old?.propertyId ?? "",
        ...(kind === "live" ? { liveAt: old?.liveAt ?? at } : {}),
        ...(kind === "popular" ? { popularAt: old?.popularAt ?? at } : {}),
        ...(kind === "hot" ? { hotAt: old?.hotAt ?? at } : {}),
        lastEmailAt: old && old.lastEmailAt > at ? old.lastEmailAt : at,
      },
    };
  });
  if (r) Object.assign(m.listing, r.after); // the next email in this scan sees the new link and id
  const update = UPDATE[kind];
  const eventId = `homes:${m.listing.id}:${kind}`;
  if (update && !(await repo.eventExists(eventId))) {
    await repo.insertEvent({ listingId: m.listing.id, kind: "update", status: "published", ...update, source: "homes", externalId: eventId, createdAt: new Date(e.at) });
  }
  await repo.saveHomesEmail({ ...log, listingId: m.listing.id, status: "matched", note: m.how });
  return "matched";
}

/** Twice-daily task: read new Homes.com listing emails. */
export async function scanHomesEmails(opts: { days?: number; max?: number } = {}) {
  const tally = { seen: 0, known: 0, skipped: 0, matched: 0, unmatched: 0 };
  const errors: string[] = [];
  if (!config.reportsMailbox.isConfigured) {
    logger.info("Homes.com email scan skipped: reports mailbox is not configured");
    return { skipped: true, tally, errors };
  }
  try {
    const { seen, known, messages } = await readReportsMailbox({
      gmail: `from:(homes@email.homes.com) (${SUBJECTS.map(s => `subject:"${s}"`).join(" OR ")})`,
      subjects: SUBJECTS, sinceDays: opts.days ?? 4, max: opts.max ?? 40, prefer: "html", known: ids => repo.matchedHomesEmails(ids),
    });
    tally.seen = seen;
    tally.known = known;
    const open = await repo.listOpen();
    for (const m of messages.sort((a, b) => a.date - b.date)) { // oldest first, so "live" lands before "hot"
      if (!/@(?:[\w-]+\.)*homes\.com$/i.test(m.from)) {
        tally.skipped++;
        continue;
      }
      tally[await ingestHomesEmail({ externalId: m.id, subject: m.subject, text: m.text, at: m.date, property: await findProperty(m.html) }, open)]++;
    }
  } catch (e) {
    errors.push(String(e instanceof Error ? e.message : e).slice(0, 300));
  }
  const status = { at: Date.now(), tally, errors };
  await setSetting("homes:lastScan", status, "system");
  logger.info("Homes.com email scan", status);
  if (errors.length) throw new Error(errors.join(" | "));
  return status;
}
