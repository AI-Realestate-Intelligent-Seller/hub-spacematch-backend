// Reads the last 14 days of Lofty leads plus the team's text/call feed, READ-ONLY (ported from
// convex/leadTrackActions.ts syncCore). Returns one record per lead; the service stores them.
// `get` is the Lofty GET call, passed in so tests can use a fake Lofty.
import { type Comm, type CommKind, kindOf } from "./new-leads.rules.js";

type Get = <T>(path: string) => Promise<T>;

export const WINDOW_DAYS = 14;
const DAY = 864e5;
const SKIP_SOURCES = new Set([19212014]); // CSV Import
const INTERNAL = /@(spacematchinc\.com|cbrealty\.com|example\.com)$/i;
const MAX_TEXT_FETCHES = 40; // per run; the rest finish on the next run

const t = (s?: string | null) => (s ? Date.parse(s.replace("GMT", "Z")) || 0 : 0);

type LoftyLead = {
  leadId: number | string;
  firstName?: string;
  lastName?: string;
  phones?: string[];
  emails?: string[];
  source?: string;
  leadSource?: number | string;
  leadTypes?: (number | string)[];
  stage?: string;
  assignedUser?: string;
  streetAddress?: string;
  city?: string;
  tags?: (string | { tagName?: string })[];
  cannotText?: boolean;
  createTime?: string;
};
type FeedRow = { leadId: number | string; agentId?: number | string; direction?: string; status?: string; communicationTime?: string; communicationType?: string; eventType?: string; callOutcome?: string | null };
type Member = { id?: number; memberUserId?: number; userId?: number; firstName?: string; lastName?: string; name?: string; email?: string };
type TextRow = { textTime?: string; direction?: string; textContent?: string; textOutcome?: string };

export type SyncedLead = {
  loftyLeadId: string;
  name: string;
  phone?: string;
  email?: string;
  source: string;
  kind: string;
  leadTypes: number[];
  stage: string;
  agentName?: string;
  street?: string;
  tags: string[];
  cannotText: boolean;
  createdAt: number;
  /** Lofty-side comms, rebuilt only when the lead's feed changed (else the stored ones are kept). */
  comms?: Comm[];
  textCount?: number;
};

async function feed(get: Get, type: "TEXT" | "CALL", start: number, end: number): Promise<FeedRow[]> {
  const out: FeedRow[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 6; i++) {
    const qs = new URLSearchParams({ type, teamView: "true", startTime: String(start), endTime: String(end), limit: "1000", ...(cursor ? { cursor } : {}) });
    const b = await get<{ data?: FeedRow[]; nextCursor?: string | null }>(`/v2.0/communication/agent?${qs}`);
    out.push(...(b?.data ?? []));
    cursor = b?.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return out;
}

/** previous: textCount per Lofty lead id already stored (unchanged leads skip the text-body fetch). */
export async function readLofty(get: Get, previous: Map<string, number>, now = Date.now()): Promise<{ leads: SyncedLead[]; fetched: number }> {
  const since = now - WINDOW_DAYS * DAY;
  // 1) newest Lofty leads (the API returns newest first)
  const raw: LoftyLead[] = [];
  for (let off = 0; off < 400; off += 100) {
    const page = (await get<{ leads?: LoftyLead[] }>(`/v1.0/leads?limit=100&offset=${off}`))?.leads ?? [];
    raw.push(...page);
    if (page.length < 100 || t(page[page.length - 1]?.createTime) < since) break;
  }
  const leads = raw.filter(l => {
    if (t(l.createTime) < since || SKIP_SOURCES.has(Number(l.leadSource))) return false;
    if ((l.emails ?? []).some(e => INTERNAL.test(e))) return false;
    return !/space ?match/i.test(`${l.firstName ?? ""} ${l.lastName ?? ""}`);
  });

  // 2) the team's texts + calls for the same window, and who's who
  const [texts, calls, membersBody] = await Promise.all([feed(get, "TEXT", since, now), feed(get, "CALL", since, now), get<{ members?: Member[] }>("/v1.0/members?limit=100")]);
  const who = new Map<string, string>();
  for (const m of membersBody?.members ?? []) {
    const n = `${m.firstName ?? ""} ${m.lastName ?? ""}`.trim() || m.name || m.email || "";
    for (const k of [m.id, m.memberUserId, m.userId]) if (k) who.set(String(k), n);
  }
  const byLead = new Map<string, FeedRow[]>();
  for (const r of [...texts, ...calls]) {
    const k = String(r.leadId);
    byLead.set(k, [...(byLead.get(k) ?? []), r]);
  }

  const out: SyncedLead[] = [];
  let fetched = 0;
  for (const l of leads) {
    const id = String(l.leadId);
    const ev = byLead.get(id) ?? [];
    const base: SyncedLead = {
      loftyLeadId: id,
      name: `${l.firstName ?? ""} ${l.lastName ?? ""}`.trim().slice(0, 120) || "Unknown",
      phone: l.phones?.[0] || undefined,
      email: l.emails?.[0] || undefined,
      source: String(l.source ?? "Unknown").trim().slice(0, 80),
      kind: kindOf(String(l.source ?? "")),
      leadTypes: (l.leadTypes ?? []).map(Number),
      stage: String(l.stage ?? ""),
      agentName: l.assignedUser || undefined,
      street: [l.streetAddress, l.city].filter(Boolean).join(", ") || undefined,
      tags: (l.tags ?? []).map(x => (typeof x === "string" ? x : x?.tagName)).filter((x): x is string => !!x).slice(0, 20),
      cannotText: !!l.cannotText,
      createdAt: t(l.createTime),
    };
    if (previous.get(id) === ev.length) {
      out.push(base); // nothing new in the feed: keep the stored timeline
      continue;
    }
    // Something changed (or first time): rebuild the Lofty-side timeline with text bodies.
    // Bodies are matched by time + direction (64-bit ids lose precision in JS).
    let contents = new Map<string, { text?: string; outcome?: string }>();
    let complete = true;
    if (ev.some(e => e.eventType === "Text")) {
      if (fetched >= MAX_TEXT_FETCHES) complete = false;
      else {
        fetched++;
        try {
          const b = await get<{ texts?: TextRow[] }>(`/v1.0/communication/text?leadId=${id}&limit=50`);
          contents = new Map((b?.texts ?? []).map(x => [`${x.textTime}|${/inbound/i.test(x.direction ?? "") ? "in" : "out"}`, { text: x.textContent, outcome: x.textOutcome }]));
        } catch {
          complete = false;
        }
      }
    }
    const comms: Comm[] = ev.map(e => {
      const inbound = /inbound/i.test(e.direction ?? "");
      const isText = e.eventType === "Text";
      const c = contents.get(`${e.communicationTime}|${inbound ? "in" : "out"}`);
      const kind: CommKind = isText ? (inbound ? "text_in" : e.communicationType === "Auto" ? "auto_text" : "text_out") : inbound ? "call_in" : "call_out";
      const comm: Comm = { at: t(e.communicationTime), kind };
      const status = (isText ? (c?.outcome ?? e.status) : (e.callOutcome ?? e.status)) || undefined;
      const text = c?.text?.slice(0, 600) || undefined;
      const by = kind === "auto_text" ? "Anna (Lofty AI)" : inbound ? undefined : who.get(String(e.agentId));
      if (status) comm.status = status;
      if (text) comm.text = text;
      if (by) comm.by = by;
      return comm;
    });
    out.push({ ...base, comms, textCount: complete ? ev.length : -1 });
  }
  return { leads: out, fetched };
}
