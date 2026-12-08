// New Leads rules, rule-based, no AI (ported from convex/leadTrackDefs.ts; the page keeps its own copy
// with the playbooks). Kind of lead from its Lofty source, and the single next step from what happened.

export type Kind = "yt_seller" | "seller_list" | "website" | "portal" | "business" | "commercial" | "renter" | "office_call" | "social_ad" | "other";

export function kindOf(source: string): Kind {
  const s = source.toLowerCase();
  if (/peak presence|youtube/.test(s)) return "yt_seller";
  if (/motivated seller|prime listing|expired|fsbo|pricing review|home value|valuation/.test(s)) return "seller_list";
  if (/luxurypresence|team website|spacematch/.test(s)) return "website";
  if (/realtor\.com|zillow|homes\.com|trulia|redfin/.test(s)) return "portal";
  if (/bizbuysell|bizquest|business/.test(s)) return "business";
  if (/crexi|loopnet|commercial/.test(s)) return "commercial";
  if (/rental|rent|zumper|apartments/.test(s)) return "renter";
  if (/office line|office call|quo/.test(s)) return "office_call";
  if (/lofty paid|facebook|instagram|meta/.test(s)) return "social_ad";
  return "other";
}

export type CommKind = "auto_text" | "text_out" | "text_in" | "call_out" | "call_in" | "hub_text" | "hub_call";
export type Comm = { at: number; kind: CommKind; status?: string; text?: string; by?: string };
export type TrackLead = { createdAt: number; name: string; phone?: string | null; stage: string; cannotText?: boolean; comms: Comm[]; handled?: string | null };
export type NextStep = { id: string; tone: "red" | "amber" | "green" | "gray"; title: string; detail: string };

export const CALL_RESULTS = ["Talked", "Left voicemail", "No answer", "Wrong number", "Booked an appointment"] as const;

const HUMAN = new Set<CommKind>(["text_out", "call_out", "call_in", "hub_text", "hub_call"]);
const mins = (ms: number) => Math.round(ms / 60000);
export const isOptOut = (t?: string) => /^\s*(stop|unsubscribe|stop all|cancel|end|quit)\W*\s*$/i.test(t ?? "");

/** What's happened + the single next step, from Lofty comms and Hub actions. Same rules as the page
 *  (the server only uses id + tone: alerts and the Home count; the page has the full wording). */
export function nextStep(l: TrackLead, now: number): NextStep {
  const comms = [...l.comms].sort((a, b) => a.at - b.at);
  const replies = comms.filter(c => c.kind === "text_in" || c.kind === "call_in");
  const lastReply = replies[replies.length - 1];
  const human = comms.filter(c => HUMAN.has(c.kind));
  const lastHuman = human[human.length - 1];
  const auto = comms.filter(c => c.kind === "auto_text");
  const age = now - l.createdAt;
  if (l.handled === "not_lead") return { id: "closed", tone: "gray", title: "Not a real lead", detail: "Marked by the team. Nothing to do." };
  if (comms.some(c => c.kind === "text_in" && isOptOut(c.text))) return { id: "optout", tone: "gray", title: "Texted STOP", detail: "Don't text again." };
  if (l.handled === "done") return { id: "done", tone: "gray", title: "Handled", detail: "Marked handled by the team." };
  if (/appointment/i.test(l.stage)) return { id: "appt", tone: "green", title: "Appointment set", detail: "" };
  if (lastReply && (!lastHuman || lastHuman.at < lastReply.at)) {
    const w = mins(now - lastReply.at);
    if (w > 3 * 1440) return { id: "replied_old", tone: "amber", title: "Replied, no call yet", detail: "" };
    return { id: "replied", tone: "red", title: "They replied: call now", detail: "" };
  }
  const undelivered = auto.length > 0 && auto.every(c => /undeliver|fail/i.test(c.status ?? ""));
  if (!lastHuman && undelivered) return { id: "undelivered", tone: "red", title: "Text didn't go through: call", detail: "" };
  if (!lastHuman && !auto.length) {
    if (!l.phone) return { id: "nophone", tone: "amber", title: "No phone number: email them", detail: "" };
    if (l.cannotText) return { id: "call", tone: "amber", title: "Can't be texted: call", detail: "" };
    if (age > 15 * 60000) return { id: "notext", tone: "red", title: "Nobody has texted yet", detail: "" };
    return { id: "wait_anna", tone: "gray", title: "Just came in", detail: "" };
  }
  if (!human.some(c => c.kind === "call_out" || c.kind === "hub_call")) {
    if (age > 20 * 3600e3) return { id: "call_due", tone: "amber", title: "No call yet: call once today", detail: "" };
    return { id: "waiting", tone: "gray", title: "Texted, waiting for a reply", detail: "" };
  }
  if (/new lead/i.test(l.stage)) return { id: "stage", tone: "amber", title: "Called: update the Lofty stage", detail: "" };
  return { id: "working", tone: "gray", title: "Being worked", detail: "" };
}

// ── Auto CMA on "what's it worth / more info" replies (Michael 2026-11-09 "both") ──
const VALUE_ASK = /\b(worth|value|valuation|apprais\w*|cma|comps|price[ds]?|pricing|how much|what (can|could|would) (i|we) get|more info(rmation)?|info please|interested|send (me )?(the )?(info|details|numbers))\b/i;
const NOT_NOW = /\b(stop|unsubscribe|wrong number|not interested|not selling|no longer|already sold|remove me|don'?t (text|contact|call))\b/i;
/** A reply that asks for a value or more information. */
export const wantsValue = (text?: string) => !!text && !isOptOut(text) && VALUE_ASK.test(text) && !NOT_NOW.test(text);
/** Seller leads only: a buyer asking "how much is 123 Main" must not start a CMA. */
export const isSellerSide = (l: { leadTypes: number[]; source: string }) => {
  const k = kindOf(l.source);
  return l.leadTypes.includes(1) || k === "yt_seller" || k === "seller_list";
};
/** Automatic CMAs per Chicago day (the Order CMA button isn't limited). */
export const AUTO_CMA_DAILY_CAP = 5;
