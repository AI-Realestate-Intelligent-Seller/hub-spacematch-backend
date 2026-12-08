// Stripe REST, just what "Pay by card" needs: Checkout Sessions (create / read / expire) and webhook
// signature checks. No SDK: form-encoded fetch keeps the Vercel bundle small.
import { createHmac, timingSafeEqual } from "node:crypto";

export type CheckoutSession = {
  id: string;
  url?: string | null;
  status?: "open" | "complete" | "expired";
  payment_status?: "paid" | "unpaid" | "no_payment_required";
  amount_total?: number | null;
  livemode?: boolean;
  metadata?: Record<string, string>;
};

export class StripeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function stripe<T = CheckoutSession>(key: string, method: "GET" | "POST", path: string, params?: Record<string, string>): Promise<T> {
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: params ? new URLSearchParams(params).toString() : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) throw new StripeError(res.status, json.error?.message ?? `Stripe answered ${res.status}`);
  return json as T;
}

/** "sk_live_…" / "rk_test_…" → its mode; null when it isn't a secret or restricted key. */
export function keyMode(key: string): "live" | "test" | null {
  const m = /^(?:rk|sk)_(live|test)_[A-Za-z0-9]{10,}$/.exec(key.trim());
  return m ? (m[1] as "live" | "test") : null;
}

export type StripeEvent = { id: string; type: string; livemode?: boolean; data: { object: CheckoutSession } };

/**
 * Checks the Stripe-Signature header against the raw body (HMAC-SHA256 of "<t>.<body>" with the endpoint's
 * whsec_ secret) and the timestamp tolerance, then parses the event. Throws when anything is off.
 */
export function verifyWebhook(raw: Buffer, header: string | undefined, secret: string, toleranceS = 300): StripeEvent {
  if (!header) throw new Error("Missing Stripe-Signature header.");
  const parts = header.split(",").map(p => p.split("=") as [string, string]);
  const t = parts.find(([k]) => k === "t")?.[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !sigs.length) throw new Error("Malformed Stripe-Signature header.");
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceS) throw new Error("Stripe webhook timestamp is too old.");
  const expected = createHmac("sha256", secret).update(`${t}.`).update(raw).digest();
  const ok = sigs.some(s => {
    const got = Buffer.from(s, "hex");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
  if (!ok) throw new Error("Stripe webhook signature doesn't match.");
  return JSON.parse(raw.toString("utf8")) as StripeEvent;
}
