// Showings and feedback without typing: agents forward ShowingTime notification emails ("SHOWING CONFIRMED",
// "SHOWING CANCELLED", "FEEDBACK RECEIVED") to the reports mailbox; every 2 hours the Hub reads them, parses them
// (plain code, no AI) and files them on the matching listing. Login links in these emails are dropped, never stored.
// Ported from convex/showingtime.ts (Viktor's Gmail tool → our own IMAP reader).
import { config } from "../../config/index.js";
import { readReportsMailbox } from "../../integrations/email/reports-mailbox.js";
import { parseShowingTime } from "../../shared/showingtime-parse.js";
import { logger } from "../../utils/logger.js";
import { setSetting } from "../settings/setting.service.js";
import * as repo from "./listing.repository.js";
import { ingestShowingEmail } from "./listing.service.js";
import { parsedShowingBody } from "./listing.validation.js";

const SUBJECTS = ["FEEDBACK RECEIVED", "SHOWING CONFIRMED", "SHOWING CANCELLED", "SHOWING CANCELED"];
const SCAN_KEY = "showingtime:lastScan";

/** Every 2 hours: file new ShowingTime emails on their listings (or the showing inbox). */
export async function scanShowingTime(opts: { days?: number; max?: number } = {}) {
  const tally: Record<string, number> = { seen: 0, known: 0, matched: 0, unmatched: 0, skipped: 0 };
  const errors: string[] = [];
  if (!config.reportsMailbox.isConfigured) {
    logger.info("ShowingTime scan skipped: reports mailbox is not configured");
    return { skipped: true, tally, errors };
  }
  try {
    const { seen, known, messages } = await readReportsMailbox({
      gmail: `subject:(${SUBJECTS.map(s => `"${s}"`).join(" OR ")})`,
      subjects: SUBJECTS,
      sinceDays: opts.days ?? 3,
      max: opts.max ?? 40,
      prefer: "text", // the parser reads line breaks (buyer's agent block)
      known: ids => repo.knownShowingExternalIds(ids),
    });
    tally.seen = seen;
    tally.known = known;
    for (const m of messages) {
      const parsed = parseShowingTime(m.subject, m.text);
      const valid = parsed && parsedShowingBody.safeParse(trim(parsed));
      if (!valid || !valid.success) {
        tally.skipped = (tally.skipped ?? 0) + 1;
        continue;
      }
      const status = await ingestShowingEmail(m.id, m.subject, valid.data);
      tally[status] = (tally[status] ?? 0) + 1;
    }
  } catch (e) {
    errors.push(String(e instanceof Error ? e.message : e).slice(0, 300));
  }
  const status = { at: Date.now(), tally, errors };
  await setSetting(SCAN_KEY, status, "system");
  logger.info("ShowingTime scan", status);
  if (errors.length) throw new Error(errors.join(" | "));
  return status;
}

/** Cut free text to the stored limits, so one long comment doesn't make a whole email unreadable. */
function trim(p: NonNullable<ReturnType<typeof parseShowingTime>>) {
  const cut = (s: string | undefined, n: number) => (s === undefined ? undefined : s.slice(0, n));
  return {
    ...p,
    address: p.address.slice(0, 200), mls: cut(p.mls, 20), when: cut(p.when, 120), interest: cut(p.interest, 200),
    priceOpinion: cut(p.priceOpinion, 200), rating: cut(p.rating, 20), experience: cut(p.experience, 500), comments: cut(p.comments, 2000),
    buyerAgent: cut(p.buyerAgent, 200),
    answers: p.answers.slice(0, 30).map(a => ({ q: a.q.slice(0, 500), a: a.a.slice(0, 2000) })),
  };
}
