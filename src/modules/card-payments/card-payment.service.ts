// "Pay by card" next to Zelle (was convex/cardPay.ts). The agent taps Pay by card → a Stripe Checkout
// Session for the order's exact amount (+3% when Michael picked "agent pays the fee") → the agent pays on
// Stripe's page → the order is settled exactly like the payment confirmer's Received button.
// A payment is confirmed by whichever comes first, all asking Stripe (never the browser):
//   - the webhook (checkout.session.completed, signed with STRIPE_WEBHOOK_SECRET),
//   - the agent landing on /pay/return (asks Stripe right then),
//   - queued re-checks (a closed tab, no webhook).
// The key: pasted by a payment confirmer in Settings (sealed in settings), else STRIPE_RESTRICTED_KEY /
// STRIPE_SECRET_KEY. A test key shows Pay by card to everyone locally, but only to confirmers in production.
import { and, desc, eq, gt } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { invalidateAllCache } from "../../integrations/cache/redis-cache.js";
import { esc, hubLink, shell, table } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { type CheckoutSession, keyMode, stripe, StripeError, verifyWebhook } from "../../integrations/stripe/stripe.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { open, seal } from "../../utils/secret-box.js";
import { enqueue } from "../jobs/job.service.js";
import { notify } from "../notifications/notification.service.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { type CardKind, type CardPayment, cardPayments } from "./card-payment.model.js";
import { PAYABLE, SETTLE } from "./card-payment.orders.js";
import { can } from "../../shared/permissions.js";

export const CARD_FEE_PCT = 3;
export const JOB_CARD_CHECK = "cardPay.check";
export type FeeMode = "agent" | "absorb";

const SETTING = "stripe.cardPayments";
const PURPOSE = "stripe-key";
const BY = "Card (Stripe)";
const SESSION_MIN = 35; // Stripe's minimum is 30
const db = () => getOrm();
const lower = (e: string) => e.trim().toLowerCase();
const isStaff = (u: AuthUser) => can(u, "card_payments.manage");
const dollars = (c: number) => Math.round(c) / 100;
const money = (c: number) => `$${dollars(c).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Payment confirmers (REEL_PAYMENT_CONFIRMERS; with none set, admins) manage Stripe and get the alerts. */
export const canManage = (u: AuthUser) =>
  isStaff(u) && (config.reelStudio.confirmers.length ? config.reelStudio.confirmers.includes(lower(u.email)) : u.role === "admin");

// ---------- the key ----------

type Saved = { sealed?: string; keyHint?: string; feeMode?: FeeMode; savedBy?: string; savedAt?: number; off?: boolean };
type Active = { key: string; mode: "live" | "test"; feeMode: FeeMode; source: "settings" | "env"; keyHint: string; savedBy: string; savedAt: number };

const saved = () => getSetting<Saved>(SETTING, {});

async function active(): Promise<Active | null> {
  const s = await saved();
  if (s.off) return null;
  let key: string | undefined;
  let source: Active["source"] = "settings";
  if (s.sealed) {
    try {
      key = open(s.sealed, PURPOSE);
    } catch {
      logger.warn("card payments: the saved Stripe key can't be read (AUTH_SECRET changed?)");
    }
  }
  if (!key && config.stripe.envKey) {
    key = config.stripe.envKey;
    source = "env";
  }
  const mode = key ? keyMode(key) : null;
  if (!key || !mode) return null;
  return {
    key, mode, source,
    feeMode: s.feeMode ?? "absorb",
    keyHint: `••••${key.slice(-4)}`,
    savedBy: source === "env" ? "server settings" : (s.savedBy ?? ""),
    savedAt: source === "env" ? 0 : (s.savedAt ?? 0),
  };
}

/** Agents see Pay by card with a live key; with a test key only locally, or confirmers in production. */
const shownTo = (cfg: Active | null, u: AuthUser): cfg is Active => !!cfg && (cfg.mode === "live" || !config.isProduction || canManage(u));

// ---------- Checkout Session ----------

function sessionParams(a: { code: string; label: string; amountCents: number; feeCents: number; agentEmail: string; agentName: string; kind: string; refId: string; backPath: string }) {
  const p: Record<string, string> = {
    mode: "payment",
    "payment_method_types[0]": "card",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(a.amountCents),
    "line_items[0][price_data][product_data][name]": a.label.slice(0, 200),
    "line_items[0][price_data][product_data][description]": `SpaceMatch Agent Hub order ${a.code}`,
    success_url: hubLink("/pay/return?s={CHECKOUT_SESSION_ID}"),
    cancel_url: hubLink(a.backPath),
    client_reference_id: a.code,
    expires_at: String(Math.floor(Date.now() / 1000) + SESSION_MIN * 60),
    "metadata[code]": a.code,
    "metadata[kind]": a.kind,
    "metadata[ref]": a.refId,
    "metadata[agent]": a.agentName.slice(0, 100),
    "payment_intent_data[description]": `${a.code} · ${a.agentName} · ${a.label}`.slice(0, 300),
    "payment_intent_data[metadata][code]": a.code,
  };
  if (a.feeCents > 0) {
    p["line_items[1][quantity]"] = "1";
    p["line_items[1][price_data][currency]"] = "usd";
    p["line_items[1][price_data][unit_amount]"] = String(a.feeCents);
    p["line_items[1][price_data][product_data][name]"] = `Card fee (${CARD_FEE_PCT}%)`;
  }
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.agentEmail)) p.customer_email = a.agentEmail;
  return p;
}

const friendly = (e: unknown) => {
  if (e instanceof StripeError) {
    if (e.status === 401) return "Stripe didn't accept that key. Copy it again from Stripe › Developers › API keys.";
    if (e.status === 403 || /permission/i.test(e.message)) return `That key isn't allowed to create payments. In Stripe, set "Checkout Sessions" to Write on the key. (Stripe said: ${e.message})`;
    return `Stripe said: ${e.message}`;
  }
  return e instanceof Error ? e.message : String(e);
};

// ---------- what the pages read ----------

const adminRow = (r: CardPayment) => ({
  id: r.id, code: r.code, kind: r.kind, agentName: r.agentName, agentEmail: r.agentEmail, label: r.label,
  amount: dollars(r.amountCents), fee: dollars(r.feeCents), total: dollars(r.totalCents),
  status: r.status === "settling" ? "open" : r.status, mode: r.mode, note: r.note ?? "",
  at: (r.paidAt ?? r.createdAt).getTime(), createdAt: r.createdAt.getTime(),
});

export async function info(actor: AuthUser) {
  const cfg = await active();
  const s = await saved();
  const manage = canManage(actor);
  const on = shownTo(cfg, actor);
  const recent = manage
    ? await db().select().from(cardPayments).where(gt(cardPayments.paidAt, new Date(0))).orderBy(desc(cardPayments.paidAt)).limit(12)
    : [];
  return {
    enabled: on,
    feePct: on && cfg.feeMode === "agent" ? CARD_FEE_PCT : 0,
    canManage: manage,
    admin: !manage
      ? null
      : {
          connected: !!cfg,
          source: cfg?.source ?? "",
          keyHint: cfg?.keyHint ?? "",
          mode: cfg?.mode ?? "",
          feeMode: cfg?.feeMode ?? s.feeMode ?? "",
          savedBy: cfg?.savedBy ?? "",
          savedAt: cfg?.savedAt ?? 0,
          hiddenTestKey: !!cfg && cfg.mode === "test" && config.isProduction,
          testKey: cfg?.mode === "test",
          webhook: !!config.stripe.webhookSecret,
          feePct: CARD_FEE_PCT,
          payments: recent.map(adminRow),
        },
  };
}

/** Staff: every card payment, newest first (admin panel). */
export async function list(actor: AuthUser) {
  if (!isStaff(actor)) throw forbidden();
  const rows = await db().select().from(cardPayments).orderBy(desc(cardPayments.createdAt)).limit(200);
  const cfg = await active();
  return { connected: !!cfg, mode: cfg?.mode ?? "", feeMode: cfg?.feeMode ?? "", webhook: !!config.stripe.webhookSecret, rows: rows.map(adminRow) };
}

// ---------- confirmers: connect / fee / turn off ----------

export async function connect(actor: AuthUser, apiKey: string, feeMode: FeeMode) {
  if (!canManage(actor)) throw forbidden("Only the payment confirmers can connect Stripe.");
  const key = apiKey.trim();
  if (/^pk_/.test(key)) throw badRequest("That's the publishable key (pk_…). Use a restricted key (rk_…) or the secret key (sk_…).");
  const mode = keyMode(key);
  if (!mode) throw badRequest("That doesn't look like a Stripe secret key. It starts with rk_live_ / sk_live_ (or _test_ for testing).");
  // Checks the key the way an order uses it: a $1.00 session, expired right away. Nobody is charged.
  try {
    const s = await stripe(key, "POST", "/checkout/sessions", sessionParams({
      code: "HUB-CHECK", label: "SpaceMatch Hub connection check (not a real order)", amountCents: 100, feeCents: feeMode === "agent" ? 3 : 0,
      agentEmail: "", agentName: actor.name || actor.email, kind: "check", refId: "check", backPath: "/settings",
    }));
    if (!s.id || !s.url) throw new Error("Stripe didn't return a payment page for the test. Try again.");
    await stripe(key, "POST", `/checkout/sessions/${s.id}/expire`).catch(() => null);
  } catch (e) {
    throw badRequest(friendly(e));
  }
  await setSetting(SETTING, { sealed: seal(key, PURPOSE), keyHint: `••••${key.slice(-4)}`, feeMode, savedBy: actor.name || actor.email, savedAt: Date.now() } satisfies Saved, actor.email);
  return { mode };
}

export async function setFee(actor: AuthUser, feeMode: FeeMode) {
  if (!canManage(actor)) throw forbidden("Only the payment confirmers can change this.");
  await setSetting(SETTING, { ...(await saved()), feeMode }, actor.email);
  return info(actor);
}

/** Turns Pay by card off (also when the key comes from .env); a later Connect turns it back on. */
export async function disconnect(actor: AuthUser) {
  if (!canManage(actor)) throw forbidden("Only the payment confirmers can change this.");
  const s = await saved();
  await setSetting(SETTING, { feeMode: s.feeMode, off: true } satisfies Saved, actor.email);
  return info(actor);
}

// ---------- agent: open the card page ----------

export async function start(actor: AuthUser, kind: CardKind, id: string): Promise<{ url: string }> {
  const cfg = await active();
  if (!shownTo(cfg, actor)) throw serviceUnavailable("Card payments aren't turned on yet. Pay by Zelle.");
  const p = await PAYABLE[kind](actor, id);
  const amountCents = Math.round(p.amount * 100);
  const feeCents = cfg.feeMode === "agent" ? Math.round((amountCents * CARD_FEE_PCT) / 100) : 0;
  const totalCents = amountCents + feeCents;
  if (totalCents < 50) throw badRequest("That's under Stripe's 50¢ minimum. Pay by Zelle.");

  // The same page is still open for this exact payment: send the agent back to it (no double session).
  const [reuse] = await db().select().from(cardPayments).where(and(
    eq(cardPayments.kind, kind), eq(cardPayments.refId, id), eq(cardPayments.code, p.code), eq(cardPayments.status, "open"),
    eq(cardPayments.totalCents, totalCents), gt(cardPayments.expiresAt, new Date(Date.now() + 5 * 60_000)),
  )).limit(1);
  if (reuse) return { url: reuse.url };

  let s: CheckoutSession;
  try {
    s = await stripe(cfg.key, "POST", "/checkout/sessions", sessionParams({ ...p, amountCents, feeCents, kind, refId: id }));
  } catch (e) {
    logger.warn("card payments: session failed", { kind, code: p.code, error: e instanceof Error ? e.message : String(e) });
    throw serviceUnavailable(`The card page couldn't open (${e instanceof StripeError ? e.message : "Stripe didn't answer"}). Pay by Zelle, or try again in a minute.`);
  }
  if (!s.id || !s.url) throw serviceUnavailable("The card page couldn't open. Pay by Zelle, or try again in a minute.");
  const now = Date.now();
  await db().insert(cardPayments).values({
    id: newId(), kind, refId: id, code: p.code, label: p.label, amountCents, feeCents, totalCents,
    agentEmail: lower(p.agentEmail), agentName: p.agentName, startedBy: lower(actor.email), backPath: p.backPath,
    sessionId: s.id, url: s.url, mode: cfg.mode, expiresAt: new Date(now + SESSION_MIN * 60_000),
  });
  await enqueue(JOB_CARD_CHECK, { sessionId: s.id }, new Date(now + 3 * 60_000));
  return { url: s.url };
}

// ---------- did Stripe get paid? ----------

const bySession = async (sessionId: string) => (await db().select().from(cardPayments).where(eq(cardPayments.sessionId, sessionId)).limit(1))[0];

async function markExpired(row: CardPayment) {
  await db().update(cardPayments).set({ status: "expired" }).where(and(eq(cardPayments.id, row.id), eq(cardPayments.status, "open")));
}

/** Settles once: whoever flips open → settling first (webhook, return page or re-check) does the work. */
async function settle(row: CardPayment, amountTotal: number | null | undefined) {
  const [mine] = await db().update(cardPayments).set({ status: "settling" }).where(and(eq(cardPayments.id, row.id), eq(cardPayments.status, "open"))).returning();
  if (!mine) return;
  const now = new Date();
  let status: "paid" | "problem" = "paid";
  let note: string;
  try {
    if (amountTotal !== mine.totalCents) {
      status = "problem";
      note = `Stripe charged ${money(amountTotal ?? 0)} but the order total was ${money(mine.totalCents)}. Nothing was started. Check it in Stripe.`;
    } else {
      const r = await SETTLE[mine.kind](mine.refId, mine.code, BY);
      if (r.ok) note = r.next;
      else {
        status = "problem";
        note = "The card was charged, but this order was already paid or cancelled. Refund it in Stripe.";
      }
    }
  } catch (e) {
    status = "problem";
    note = `The card was charged, but starting the order failed (${e instanceof Error ? e.message : String(e)}). Start it by hand in the Hub.`;
    logger.error("card payments: settle failed", { code: mine.code, error: String(e) });
  }
  await db().update(cardPayments).set({ status, note, paidAt: now }).where(eq(cardPayments.id, mine.id));
  await invalidateAllCache(); // the order moved on (paid, mailing, Reel queued)
  await alert({ ...mine, status, note, paidAt: now }).catch(e => logger.warn("card payments: alert failed", { error: String(e) }));
}

/** Applies what Stripe says about a session. Returns true while it's still worth checking again. */
async function apply(row: CardPayment, s: Pick<CheckoutSession, "status" | "payment_status" | "amount_total">): Promise<boolean> {
  if (s.payment_status === "paid") {
    await settle(row, s.amount_total);
    return false;
  }
  if (s.status === "expired" || Date.now() > row.expiresAt.getTime() + 2 * 60_000) {
    await markExpired(row);
    return false;
  }
  return true;
}

/** Asks Stripe about one session now. `reschedule`: queue the next re-check while it's still open. */
export async function check(sessionId: string, reschedule = false) {
  const row = await bySession(sessionId);
  if (!row || row.status !== "open") return row?.status ?? "missing";
  const cfg = await active();
  let again = true;
  if (cfg) {
    try {
      again = await apply(row, await stripe(cfg.key, "GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`));
    } catch (e) {
      logger.warn("card payments: check failed", { code: row.code, error: e instanceof Error ? e.message : String(e) });
    }
  }
  await db().update(cardPayments).set({ checks: row.checks + 1 }).where(eq(cardPayments.id, row.id));
  if (again && reschedule && Date.now() < row.expiresAt.getTime() + 30 * 60_000) {
    const next = Math.min(Date.now() + 10 * 60_000, row.expiresAt.getTime() + 3 * 60_000);
    await enqueue(JOB_CARD_CHECK, { sessionId }, new Date(Math.max(next, Date.now() + 60_000)));
  }
  return (await bySession(sessionId))?.status ?? "missing";
}

/** /pay/return: Stripe sent the agent back. Ask Stripe right now. */
export async function returned(actor: AuthUser, sessionId: string) {
  const row = await bySession(sessionId);
  const me = lower(actor.email);
  if (!row || !(row.agentEmail === me || row.startedBy === me || isStaff(actor))) return null;
  if (row.status === "open") await check(sessionId);
  const r = (await bySession(sessionId))!;
  return {
    status: r.status === "settling" ? "open" : r.status, code: r.code, label: r.label, kind: r.kind, backPath: r.backPath, note: r.note ?? "",
    amount: dollars(r.amountCents), fee: dollars(r.feeCents), total: dollars(r.totalCents),
  };
}

/** POST /card-payments/webhook (raw body, signed). Unknown sessions (the Settings key check) are ignored. */
export async function webhook(raw: Buffer, signature: string | undefined) {
  if (!config.stripe.webhookSecret) throw serviceUnavailable("STRIPE_WEBHOOK_SECRET is not set.");
  let event;
  try {
    event = verifyWebhook(raw, signature, config.stripe.webhookSecret);
  } catch (e) {
    throw badRequest(e instanceof Error ? e.message : "Bad signature.");
  }
  const s = event.data?.object;
  const row = s?.id ? await bySession(s.id) : undefined;
  if (!row) return { received: true, handled: false };
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      if (row.status === "open" && s.payment_status === "paid") await settle(row, s.amount_total);
      break;
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired":
      if (row.status === "open") await markExpired(row);
      break;
  }
  return { received: true, handled: true };
}

// ---------- tell the confirmers ----------

async function alert(r: CardPayment) {
  const bad = r.status === "problem";
  const to = [...new Set([config.reelStudio.alertEmail, ...config.reelStudio.confirmers].filter((e): e is string => !!e).map(lower))];
  if (!to.length) return;
  const title = `${bad ? "⚠️ Card payment needs a look" : "💳 Paid by card"} · ${r.agentName} · ${money(r.totalCents)} · ${r.code}`;
  await notify(to, "orders", { title: bad ? "Card payment needs a look" : `Paid by card: ${money(r.totalCents)}`, body: `${r.agentName} · ${r.label}`, url: r.backPath });
  const rows: [string, string][] = [
    ["Agent", r.agentName], ["Order", r.code], ["For", r.label], ["Order amount", money(r.amountCents)],
    ["Card fee", r.feeCents > 0 ? `${money(r.feeCents)} (paid by the agent)` : "Stripe's fee comes out of your payout"],
    ["Charged to the card", money(r.totalCents)], ["Stripe mode", r.mode === "live" ? "Live" : "Test (no real money)"],
    [bad ? "Needs you" : "What happened", r.note ?? ""],
  ];
  const html = shell(
    bad ? "A card payment needs a look" : "Paid by card",
    `<p style="color:#333;font-size:15px">${bad ? "Stripe took the payment, but the Hub didn't start anything for it." : `${esc(r.agentName)} paid by card. Stripe confirmed it, so the Hub handled it like your Received button. Nothing for you to do.`}</p>${table(rows)}`,
    { href: hubLink(r.backPath), label: "Open in the Hub" },
  );
  for (const email of to) await sendMail({ to: email, subject: title, text: `${title}\n${r.note ?? ""}\n${hubLink(r.backPath)}`, html, tag: "card-payments.alert" });
}

