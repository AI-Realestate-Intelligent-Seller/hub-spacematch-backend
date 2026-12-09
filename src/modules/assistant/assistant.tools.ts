// Jarvis's tools. Each one is a request to our own API sent with the asking person's own sign-in, so Jarvis sees
// and can do exactly what that person can in the Hub — the same permission checks, nothing more.
//  - Lookups (GET) run right away.
//  - Actions (POST/PATCH) never run when Claude asks: the person sees a Confirm card first (assistant.service).
// Adding a tool = one entry below.
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { config } from "../../config/index.js";
import type { AuthUser } from "../../types/auth.js";

type ToolDef = {
  name: string;
  description: string;
  input: z.ZodObject;
  /** Only offered to admin and ops (the API checks again). */
  staffOnly?: boolean;
  /** Path under /api/v1 for this call. */
  path: (input: Record<string, unknown>) => string;
  /** What the chat shows while/after it runs, e.g. "Checked your listings". */
  label: string;
  /** Actions only: how the change is sent, and the body (built from the input without `summary`). */
  method?: "POST" | "PATCH";
  body?: (input: Record<string, unknown>) => Record<string, unknown>;
  /** Actions only: the facts shown on the Confirm card next to Claude's summary, so it can't hide what is sent. */
  fields?: (input: Record<string, unknown>) => [string, unknown][];
};

const none = z.object({});
/** Every action carries the sentence the person confirms. */
const summary = z.string().trim().min(5).max(240)
  .describe("One plain sentence saying exactly what will happen, with names (not ids), e.g. \"Log a call with Maria Lopez: Left voicemail.\" The person reads this before confirming.");
const note = (what: string) => z.string().trim().max(1000).optional().describe(what);
/** The input minus `summary`. */
const bodyOf = (i: Record<string, unknown>) => {
  const { summary: _s, id: _id, ...rest } = i;
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
};
const id = z.string().trim().min(1).max(80);
const enc = (v: unknown) => encodeURIComponent(String(v));
const query = (params: Record<string, unknown>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

const TOOLS: ToolDef[] = [
  {
    name: "my_profile",
    description: "The signed-in person's own Hub profile: name, email, role (admin, ops, agent, guest), phone, title, license number, bio.",
    input: none, path: () => "/users/me", label: "Checked your profile",
  },
  {
    name: "today",
    description: "The agent's Lofty CRM 'Today' card: tasks, appointments, new leads and follow-ups due today. "
      + "agentName is only for admin/ops looking at another agent's day; leave it out for the person's own day.",
    input: z.object({ agentName: z.string().trim().max(120).optional().describe("Agent's full name (admin/ops only)") }),
    path: i => `/today${query({ agentName: i.agentName })}`, label: "Checked today in Lofty",
  },
  {
    name: "my_appointments",
    description: "Lead Desk appointments booked for this agent: upcoming ones and those from the last 30 days, with stage and outcome.",
    input: none, path: () => "/desk/appointments", label: "Checked your appointments",
  },
  {
    name: "desk_summary",
    description: "Lead Desk counts: this agent's pending appointments, outcomes due, next appointment; for staff also the desk queue (to vet, rebook, waiting, follow-up).",
    input: none, path: () => "/desk/home-counts", label: "Checked the Lead Desk",
  },
  {
    name: "cma_requests",
    description: "CMA (comparative market analysis) report requests this person can see, with address, status and dates.",
    input: none, path: () => "/cma", label: "Checked CMA requests",
  },
  {
    name: "cma_request",
    description: "One CMA request in detail, by its id (from cma_requests).",
    input: z.object({ id }), path: i => `/cma/${enc(i.id)}`, label: "Opened a CMA request",
  },
  {
    name: "listings",
    description: "Listings in the Hub. scope 'mine' = only this agent's listings; 'all' = every listing the person may see.",
    input: z.object({ scope: z.enum(["mine", "all"]).optional() }),
    path: i => `/listings${query({ scope: i.scope ?? "mine" })}`, label: "Checked listings",
  },
  {
    name: "listing",
    description: "One listing in detail, by id (from listings). section: 'summary' (default), 'numbers' (views, showings, ads, web stats) or 'activity' (recent events).",
    input: z.object({ id, section: z.enum(["summary", "numbers", "activity"]).optional() }),
    path: i => `/listings/${enc(i.id)}${query({ section: i.section })}`, label: "Opened a listing",
  },
  {
    name: "inbox",
    description: "Form submissions in the Hub inbox (seller and buyer leads, home-value requests, showing feedback, other forms). "
      + "status filters by new, contacted or done; mine=true limits to this agent's own.",
    input: z.object({ status: z.enum(["new", "contacted", "done", "all"]).optional(), mine: z.boolean().optional() }),
    path: i => `/forms/inbox${query({ status: i.status, scope: i.mine ? "mine" : undefined })}`, label: "Checked the inbox",
  },
  {
    name: "help_requests",
    description: "Get Help requests (questions agents sent to the office) this person can see, with status and replies.",
    input: none, path: () => "/help-requests", label: "Checked help requests",
  },
  {
    name: "open_houses",
    description: "Open houses from today on.",
    input: none, path: () => "/open-houses", label: "Checked open houses",
  },
  {
    name: "past_clients",
    description: "This agent's past clients list (for staying in touch).",
    input: none, path: () => "/past-clients", label: "Checked past clients",
  },
  {
    name: "growth_score",
    description: "This agent's Growth Score card: score, the checks behind it and what would raise it.",
    input: none, path: () => "/growth-score/card", label: "Checked your Growth Score",
  },
  {
    name: "announcements",
    description: "Current office announcements.",
    input: none, path: () => "/announcements", label: "Checked announcements",
  },
  {
    name: "seller_list_orders",
    description: "This agent's seller list orders (Cook County seller lists) and their mailing status.",
    input: none, path: () => "/seller-lists/mine", label: "Checked seller lists",
  },
  {
    name: "reel_orders",
    description: "This agent's Reel Studio video orders and their status.",
    input: none, path: () => "/reel-studio/orders", label: "Checked reel orders",
  },
  {
    name: "ad_orders",
    description: "This agent's paid ad orders for listings and their status.",
    input: none, path: () => "/ad-orders/mine", label: "Checked ad orders",
  },
  {
    name: "new_leads_board",
    description: "Staff only. The New Leads board: recent leads from Lofty with source, who is handling them, calls logged, replies and CMA status.",
    staffOnly: true, input: none, path: () => "/new-leads/board", label: "Checked the New Leads board",
  },
  {
    name: "needs_now",
    description: "Staff only. Leads that need someone right now (urgent / unanswered).",
    staffOnly: true, input: none, path: () => "/new-leads/needs-now", label: "Checked urgent leads",
  },
  {
    name: "desk_board",
    description: "Staff only. The Lead Desk board: every open desk lead and appointment, plus each agent's booking load.",
    staffOnly: true, input: none, path: () => "/desk/board", label: "Checked the desk board",
  },
  {
    name: "team_roster",
    description: "Staff only. The team roster: agents with contact details and status.",
    staffOnly: true, input: none, path: () => "/team/roster", label: "Checked the team roster",
  },
  {
    name: "team_growth",
    description: "Staff only. Growth Scores across the team.",
    staffOnly: true, input: none, path: () => "/growth-score/team", label: "Checked team Growth Scores",
  },
];

// ---- Actions: shown to the person to confirm before they run ----
TOOLS.push(
  {
    name: "ask_office_for_help",
    description: "Action. Send a Get Help request to someone on the support team (same as the Get help page). "
      + "Look up help_requests first: its `support` list has who can be asked (toEmail).",
    input: z.object({
      summary,
      toEmail: z.email().describe("Support person's email, from help_requests → support"),
      topic: z.string().trim().min(1).max(80).describe("Short topic, e.g. 'Lofty login' or 'Listing photos'"),
      details: z.string().trim().max(2000).optional().describe("What they need, in their words"),
      urgency: z.enum(["now", "today", "week"]),
    }),
    method: "POST", path: () => "/help-requests", body: i => ({ details: "", ...bodyOf(i) }),
    fields: i => [["To", i.toEmail], ["Topic", i.topic], ["When", i.urgency], ["Details", i.details]],
    label: "Sent a help request",
  },
  {
    name: "update_help_request",
    description: "Action. For people who handle help requests: set a request's status and optionally a reply note to the agent.",
    input: z.object({ summary, id, status: z.enum(["new", "in_progress", "waiting", "done"]), reply: note("Reply shown to the agent") }),
    method: "PATCH", path: i => `/help-requests/${enc(i.id)}/status`, body: bodyOf,
    fields: i => [["Status", i.status], ["Reply", i.reply]],
    label: "Updated a help request",
  },
  {
    name: "update_inbox_item",
    description: "Action. Mark an inbox form submission as new, contacted or done, optionally with notes (replaces its notes).",
    input: z.object({ summary, id, status: z.enum(["new", "contacted", "done"]), notes: z.string().trim().max(2000).optional() }),
    method: "PATCH", path: i => `/forms/inbox/${enc(i.id)}`, body: bodyOf,
    fields: i => [["Status", i.status], ["Notes", i.notes]],
    label: "Updated an inbox item",
  },
  {
    name: "respond_to_appointment",
    description: "Action. Accept or decline a Lead Desk appointment booked for this agent (ids from my_appointments).",
    input: z.object({ summary, id, action: z.enum(["accept", "decline"]), reason: z.string().trim().max(300).optional().describe("Why, when declining") }),
    method: "POST", path: i => `/desk/appointments/${enc(i.id)}/respond`, body: bodyOf,
    fields: i => [["Answer", i.action], ["Reason", i.reason]],
    label: "Answered an appointment",
  },
  {
    name: "log_appointment_outcome",
    description: "Action. Log how a Lead Desk appointment went (ids from my_appointments): met, signed, rescheduled, no_show or not_fit.",
    input: z.object({ summary, id, outcome: z.enum(["met", "signed", "rescheduled", "no_show", "not_fit"]), note: note("Short note") }),
    method: "POST", path: i => `/desk/appointments/${enc(i.id)}/outcome`, body: bodyOf,
    fields: i => [["Outcome", i.outcome], ["Note", i.note]],
    label: "Logged an appointment outcome",
  },
  {
    name: "update_my_profile",
    description: "Action. Change the signed-in person's own profile (Settings › Profile): title, phone and/or bio. "
      + "Send only the fields that change; a new bio replaces the old one. When asked to write a bio, check my_profile first "
      + "and write it from what the Hub knows (name, title, listings, Growth Score) without inventing awards, years or numbers; "
      + "put the whole bio text in the Confirm card.",
    input: z.object({
      summary,
      title: z.string().trim().min(1).max(120).optional().describe("Job title, e.g. 'Broker Associate'"),
      phone: z.string().trim().min(7).max(40).optional(),
      bio: z.string().trim().min(20).max(2000).optional().describe("The full new bio, plain text, first person or third person as asked"),
    }).refine(i => i.title || i.phone || i.bio, { message: "Give at least one field to change." }),
    method: "PATCH", path: () => "/users/me", body: bodyOf,
    fields: i => [["Title", i.title], ["Phone", i.phone], ["Bio", i.bio]],
    label: "Updated your profile",
  },
  {
    name: "refresh_today",
    description: "Action. Rebuild the agent's Lofty 'Today' card now (skipped if it was refreshed in the last 10 minutes).",
    input: z.object({ summary }),
    method: "POST", path: () => "/today/refresh", body: () => ({}),
    fields: () => [],
    label: "Refreshed Today",
  },
  {
    name: "new_lead_log_call",
    description: "Staff only. Action. Log a call on a New Leads lead (ids from new_leads_board).",
    staffOnly: true,
    input: z.object({ summary, id, result: z.enum(["Talked", "Left voicemail", "No answer", "Wrong number", "Booked an appointment"]), note: note("What was said") }),
    method: "POST", path: i => `/new-leads/${enc(i.id)}/call`, body: bodyOf,
    fields: i => [["Result", i.result], ["Note", i.note]],
    label: "Logged a call",
  },
  {
    name: "new_lead_set_handled",
    description: "Staff only. Action. Mark a New Leads lead as done or not a lead, or clear that mark ('').",
    staffOnly: true,
    input: z.object({ summary, id, handled: z.enum(["done", "not_lead", ""]) }),
    method: "POST", path: i => `/new-leads/${enc(i.id)}/handled`, body: bodyOf,
    fields: i => [["Mark as", i.handled || "not handled"]],
    label: "Marked a lead",
  },
  {
    name: "new_lead_to_desk",
    description: "Staff only. Action. Send a New Leads lead to the Lead Desk queue so the desk vets and books it.",
    staffOnly: true,
    input: z.object({ summary, id }),
    method: "POST", path: i => `/new-leads/${enc(i.id)}/desk`, body: () => ({}),
    fields: () => [],
    label: "Sent a lead to the Lead Desk",
  },
  {
    name: "new_lead_order_cma",
    description: "Staff only. Action. Order a CMA (pricing report) for a New Leads lead's property; needs the lead's address in Lofty.",
    staffOnly: true,
    input: z.object({ summary, id }),
    method: "POST", path: i => `/new-leads/${enc(i.id)}/cma`, body: () => ({}),
    fields: () => [],
    label: "Ordered a CMA",
  },
);

const isStaff = (user: AuthUser) => user.role === "admin" || user.role === "ops";
const byName = new Map(TOOLS.map(t => [t.name, t]));

function schemaOf(input: z.ZodObject): Anthropic.Beta.BetaTool.InputSchema {
  const { $schema: _drop, ...schema } = z.toJSONSchema(input) as Record<string, unknown>;
  return { ...schema, type: "object" } as Anthropic.Beta.BetaTool.InputSchema;
}

// Built once: the same list (same order) every time keeps the prompt cache warm.
const definitions = TOOLS.map(t => ({ def: t, tool: { name: t.name, description: t.description, input_schema: schemaOf(t.input) } satisfies Anthropic.Beta.BetaTool }));
const everyone = definitions.filter(d => !d.def.staffOnly).map(d => d.tool);
const staffTools = definitions.map(d => d.tool);

export const toolsFor = (user: AuthUser): Anthropic.Beta.BetaTool[] => (isStaff(user) ? staffTools : everyone);
export const toolLabel = (name: string) => byName.get(name)?.label ?? "Looked something up";
export const isAction = (name: string) => Boolean(byName.get(name)?.method);

/** Checks an action's input. Returns what the Confirm card shows, or why it can't be proposed. */
export function prepareAction(user: AuthUser, name: string, rawInput: unknown):
  | { ok: true; input: Record<string, unknown>; summary: string; fields: [string, string][] }
  | { ok: false; error: string } {
  const def = byName.get(name);
  if (!def?.method || (def.staffOnly && !isStaff(user))) return { ok: false, error: `Unknown action: ${name}` };
  const parsed = def.input.safeParse(rawInput ?? {});
  if (!parsed.success) return { ok: false, error: `Invalid input: ${parsed.error.issues.map(i => `${i.path.join(".")} ${i.message}`).join("; ")}` };
  const input = parsed.data as Record<string, unknown>;
  return { ok: true, input, summary: String(input.summary), fields: actionFields(name, input) };
}

export function actionFields(name: string, input: Record<string, unknown>): [string, string][] {
  return (byName.get(name)?.fields?.(input) ?? [])
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => [k, String(v)] as [string, string]);
}

/** The asking person's sign-in, forwarded so our API applies their permissions. */
export type Caller = { user: AuthUser; headers: Record<string, string> };

const SECRET_KEY = /(token|secret|password|hash|apikey|api_key|signature|cookie|credential)/i;
const MAX_RESULT = 30_000;

/** Keeps tool results small and free of secrets: long text cut, long lists shortened. */
function compact(value: unknown, listMax: number, depth = 0): unknown {
  if (typeof value === "string") {
    if (value.length > 200 && !/\s/.test(value.slice(0, 200))) return "[data omitted]"; // base64, signed URLs
    return value.length > 400 ? `${value.slice(0, 400)}…` : value;
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, listMax).map(v => compact(v, listMax, depth + 1));
    return value.length > listMax ? [...items, `…and ${value.length - listMax} more`] : items;
  }
  if (value && typeof value === "object") {
    if (depth > 6) return "[…]";
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k) || v === null || v === undefined || v === "") continue;
      out[k] = compact(v, listMax, depth + 1);
    }
    return out;
  }
  return value;
}

export function toResultText(body: unknown): string {
  for (const listMax of [60, 25, 10]) {
    const text = JSON.stringify(compact(body, listMax));
    if (text.length <= MAX_RESULT) return text;
  }
  return `${JSON.stringify(compact(body, 5)).slice(0, MAX_RESULT)}… [cut: too long]`;
}

/** Runs one tool call (a lookup, or an action the person confirmed). Returns text for the model and whether it failed. */
export async function runTool(caller: Caller, name: string, rawInput: unknown): Promise<{ text: string; error: boolean }> {
  const def = byName.get(name);
  if (!def || (def.staffOnly && !isStaff(caller.user))) return { text: `Unknown tool: ${name}`, error: true };
  const parsed = def.input.safeParse(rawInput ?? {});
  if (!parsed.success) return { text: `Invalid input: ${parsed.error.issues.map(i => i.message).join("; ")}`, error: true };
  const input = parsed.data as Record<string, unknown>;
  const url = `${config.apiUrl.replace(/\/+$/, "")}/api/v1${def.path(input)}`;
  const method = def.method ?? "GET";
  try {
    const res = await fetch(url, {
      method,
      headers: { Accept: "application/json", ...(method === "GET" ? {} : { "Content-Type": "application/json" }), ...caller.headers },
      ...(method === "GET" ? {} : { body: JSON.stringify(def.body?.(input) ?? {}) }),
      signal: AbortSignal.timeout(25_000),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const message = (body as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`;
      return { text: `The Hub refused this (${res.status}): ${message}`, error: true };
    }
    return { text: toResultText(body), error: false };
  } catch (error) {
    return { text: `Couldn't reach the Hub: ${error instanceof Error ? error.message : String(error)}`, error: true };
  }
}
