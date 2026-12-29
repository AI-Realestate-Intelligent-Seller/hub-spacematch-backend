// Lob (https://lob.com): prints and mails 6x11 postcards. Each card = two one-page PDFs (front, back).
// Lob prints its own address block + postage in a white box on the back (4 x 2.375 in, bottom right).
// test_ keys render the card and pretend to mail it (free); live_ keys print, mail and bill.
import { config } from "../../config/index.js";

export type LobAddress = { name: string; line1: string; line2?: string; city: string; state: string; zip: string };
export type LobResult = { id?: string; expected?: string; url?: string; thumbs?: string[]; error?: string; fatal?: boolean };

// Return address on every card: the office (Evanston since 2026-11-12).
export const LOB_FROM = { line1: "2822 Central St", city: "Evanston", state: "IL", zip: "60201" };

const clip = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Key for proofs (always a test key) or for sending (live when configured). */
export function lobKey(kind: "proof" | "send"): string | undefined {
  return kind === "proof" ? config.lob.testKey : config.lob.mode === "live" ? config.lob.secretKey : config.lob.testKey;
}

/** Whether Lob knows this secret key (a free lookup that changes nothing): null = yes. */
export async function checkLobKey(key: string): Promise<null | "refused" | "unreachable"> {
  try {
    const r = await fetch("https://api.lob.com/v1/postcards?limit=1", { headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}` }, signal: AbortSignal.timeout(15_000) });
    return r.ok ? null : r.status === 401 || r.status === 403 ? "refused" : "unreachable";
  } catch {
    return "unreachable";
  }
}

function friendly(msg: string, code?: string) {
  if (code === "payment_method_unverified" || /payment method/i.test(msg))
    return "Lob can't mail yet: the Lob account needs a verified card or bank account (Lob dashboard → Settings → Billing).";
  return msg;
}

/** Creates one postcard. `idempotencyKey` makes a retried request return the same card instead of a second one. */
export async function createPostcard(
  key: string,
  card: { to: LobAddress; fromName: string; front: Uint8Array; back: Uint8Array; description: string; metadata: Record<string, string> },
  idempotencyKey: string,
): Promise<LobResult> {
  const fd = new FormData();
  const add = (k: string, v: string | undefined) => {
    if (v) fd.append(k, v);
  };
  add("description", clip(card.description, 255));
  add("to[name]", clip(card.to.name, 40));
  add("to[address_line1]", clip(card.to.line1, 64));
  add("to[address_line2]", clip(card.to.line2, 64));
  add("to[address_city]", clip(card.to.city, 200));
  add("to[address_state]", clip(card.to.state, 2).toUpperCase());
  add("to[address_zip]", clip(card.to.zip, 10));
  add("from[name]", clip(card.fromName, 40));
  add("from[address_line1]", LOB_FROM.line1);
  add("from[address_city]", LOB_FROM.city);
  add("from[address_state]", LOB_FROM.state);
  add("from[address_zip]", LOB_FROM.zip);
  add("size", "6x11");
  add("mail_type", "usps_standard");
  add("use_type", "marketing");
  for (const [k, v] of Object.entries(card.metadata)) add(`metadata[${k}]`, clip(v, 500));
  fd.append("front", new Blob([card.front as BlobPart], { type: "application/pdf" }), "front.pdf");
  fd.append("back", new Blob([card.back as BlobPart], { type: "application/pdf" }), "back.pdf");
  const auth = `Basic ${Buffer.from(`${key}:`).toString("base64")}`;
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try {
      r = await fetch("https://api.lob.com/v1/postcards", {
        method: "POST",
        headers: { Authorization: auth, "Idempotency-Key": idempotencyKey },
        body: fd,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      if (attempt < 2) {
        await new Promise(res => setTimeout(res, 2000 * (attempt + 1)));
        continue;
      }
      return { error: `Couldn't reach Lob: ${String(e).slice(0, 120)}` };
    }
    const j = (await r.json().catch(() => ({}))) as {
      id?: string;
      expected_delivery_date?: string;
      url?: string;
      thumbnails?: { large?: string; medium?: string }[];
      error?: { message?: string; code?: string };
    };
    if (r.ok && j.id)
      return { id: j.id, expected: j.expected_delivery_date, url: j.url, thumbs: (j.thumbnails ?? []).map(t => t.large ?? t.medium ?? "").filter(Boolean) };
    if ((r.status === 429 || r.status >= 500) && attempt < 3) {
      await new Promise(res => setTimeout(res, 3000 * (attempt + 1)));
      continue;
    }
    const msg = j.error?.message ?? `Lob error ${r.status}`;
    // Account-wide problems stop the whole run; a bad address only skips that one card.
    const fatal = r.status === 401 || r.status === 403 || r.status === 429 || r.status >= 500 || j.error?.code === "payment_method_unverified";
    return { error: friendly(msg, j.error?.code), fatal };
  }
}
