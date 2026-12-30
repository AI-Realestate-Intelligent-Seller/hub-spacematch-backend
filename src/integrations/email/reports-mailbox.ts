// Reads the "reports mailbox" (team@ in production) over IMAP: agents forward Zillow daily reports and
// ShowingTime notifications there. imapflow/mailparser load lazily so the API boots without them.
import { config } from "../../config/index.js";
import { htmlToText } from "../../shared/zillow-report-parse.js";
import { serviceUnavailable } from "../../utils/http-error.js";

export type MailboxMessage = { id: string; from: string; subject: string; text: string; /** The raw HTML part, for its links ("" when there is none). */ html: string; date: number };

export type MailboxQuery = {
  /** Gmail search (used when the host is Gmail), without the date part. */
  gmail: string;
  /** Any IMAP server: subjects to look for (one is enough). */
  subjects: string[];
  sinceDays: number;
  max: number;
  /** Plain text keeps line breaks (ShowingTime); HTML first suits emails whose numbers are only in HTML (Zillow). */
  prefer: "text" | "html";
  /** Returns the ids already processed, so their bodies aren't downloaded again. */
  known: (ids: string[]) => Promise<Set<string>>;
};

const isGmail = () => /(^|\.)(gmail|googlemail)\.com$/i.test(config.reportsMailbox.host);

export async function readReportsMailbox(q: MailboxQuery): Promise<{ seen: number; known: number; messages: MailboxMessage[] }> {
  const box = config.reportsMailbox;
  if (!box.isConfigured) throw serviceUnavailable("The reports mailbox is not configured (REPORTS_IMAP_USER / REPORTS_IMAP_PASSWORD).");
  const [{ ImapFlow }, { simpleParser }] = await Promise.all([import("imapflow"), import("mailparser")]);
  const client = new ImapFlow({ host: box.host, port: box.port, secure: true, auth: { user: box.user!, pass: box.password! }, logger: false });
  await client.connect();
  const messages: MailboxMessage[] = [];
  let seen = 0;
  let knownCount = 0;
  try {
    const lock = await client.getMailboxLock(box.mailbox);
    try {
      const since = new Date(Date.now() - q.sinceDays * 864e5);
      const search = isGmail()
        ? { gmraw: `${q.gmail} newer_than:${q.sinceDays}d` }
        : q.subjects.length === 1 ? { subject: q.subjects[0], since } : { or: q.subjects.map(subject => ({ subject })), since };
      const uids = ((await client.search(search, { uid: true })) || []).slice(-q.max);
      if (!uids.length) return { seen, known: knownCount, messages };
      const heads: { uid: number; id: string }[] = [];
      for await (const m of client.fetch(uids, { envelope: true }, { uid: true })) {
        heads.push({ uid: m.uid, id: `imap:${m.envelope?.messageId ?? `${box.user}:${m.uid}`}` });
      }
      seen = heads.length;
      const known = await q.known(heads.map(h => h.id));
      knownCount = known.size;
      for (const h of heads) {
        if (known.has(h.id)) continue;
        const msg = await client.fetchOne(String(h.uid), { source: true }, { uid: true });
        if (!msg || !msg.source) continue;
        const parsed = await simpleParser(msg.source);
        const html = parsed.html ? htmlToText(parsed.html) : "";
        const plain = parsed.text ?? "";
        const text = q.prefer === "html" ? html || plain : plain || html;
        messages.push({ id: h.id, from: parsed.from?.value[0]?.address ?? "", subject: parsed.subject ?? "", text, html: parsed.html || "", date: (parsed.date ?? new Date()).getTime() });
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return { seen, known: knownCount, messages };
}
