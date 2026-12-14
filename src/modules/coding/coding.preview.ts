// One click from the Coding desk into a task's preview, signed in, without any login.
//
// Two walls stood in the way:
//  1. Vercel Authentication on preview deployments (a Vercel login). The link carries the frontend project's
//     "Protection Bypass for Automation" secret (CODING_PREVIEW_BYPASS) with x-vercel-set-bypass-cookie, so Vercel lets
//     this browser in and remembers it.
//  2. The Hub's own sign-in on the preview, which runs on the TEST database. The live API signs a short-lived ticket
//     for the admin who clicked (DESK_PREVIEW_SECRET, shared with the previews as PREVIEW_DESK_PREVIEW_SECRET); the
//     preview's API checks it, makes sure that admin exists on the test database, and signs them in to both the Hub
//     and the admin panel there. It works only on previews, only for this task's branch, and only for 5 minutes.
//
//   live:    POST /coding/tasks/:id/preview-link        (admins) → { url }
//   preview: GET  /desk-preview/enter?ticket=&to=        → sign-in cookies, then the page `to`
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { serializeSignedCookie } from "better-call";
import { config } from "../../config/index.js";
import type { AuthUser } from "../../types/auth.js";
import { conflict, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { getAuth } from "../auth/auth.js";
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import { findUserByEmail } from "../users/user.repository.js";
import { users } from "../users/user.model.js";
import type { CodingTask } from "./coding.model.js";
import { branchOf, previewUrlOf } from "./coding.service.js";

const TICKET_MS = 5 * 60_000;
type Ticket = { email: string; name: string; branch: string; until: number; nonce: string };

const sign = (body: string, secret: string) => createHmac("sha256", secret).update(`desk-preview:${body}`).digest("base64url");

export function makeTicket(t: Omit<Ticket, "nonce" | "until">, secret: string, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ ...t, until: now + TICKET_MS, nonce: randomBytes(9).toString("base64url") })).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

/** The ticket's contents if it's genuine, unexpired and for this branch (when the branch is known); else null. */
export function readTicket(ticket: string, secret: string, branch: string | undefined, now = Date.now()): Ticket | null {
  const [body, mac] = ticket.split(".");
  if (!body || !mac || !secret) return null;
  const want = Buffer.from(sign(body, secret));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Ticket;
    if (typeof t.email !== "string" || typeof t.until !== "number" || t.until < now) return null;
    if (branch && t.branch !== branch) return null;
    return t;
  } catch {
    return null;
  }
}

/** Only a path on the same site (no //host, no scheme). */
export const safePath = (to: unknown) => (typeof to === "string" && /^\/(?![/\\])[^\s]*$/.test(to) ? to : "/admin-panel");

/** Live API: the one-click link into the task's preview. */
export function previewLink(actor: AuthUser, task: CodingTask, to?: string) {
  const front = previewUrlOf(task);
  if (!front) throw conflict("This task has no preview right now.");
  const secret = config.coding.previewSecret;
  if (!secret) throw serviceUnavailable("Set DESK_PREVIEW_SECRET on the backend (and the same value as PREVIEW_DESK_PREVIEW_SECRET in its Vercel Preview settings) to open previews signed in.");
  const params = new URLSearchParams({ ticket: makeTicket({ email: actor.email.toLowerCase(), name: actor.name, branch: branchOf(task) }, secret), to: safePath(to) });
  const bypass = config.coding.previewBypass;
  if (bypass) {
    params.set("x-vercel-protection-bypass", bypass);
    params.set("x-vercel-set-bypass-cookie", "true");
  }
  return { url: `${front}/api/v1/desk-preview/enter?${params}`, vercelLogin: !bypass };
}

/** Preview API: checks the ticket, then signs that admin in (Hub and admin panel) on the test database. */
export const deskPreviewRoutes = Router();
deskPreviewRoutes.get("/enter", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const page = (title: string, text: string) =>
    res.status(403).type("html").send(`<!doctype html><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">${esc(title)}</h1><p>${esc(text)}</p></body>`);
  if (!config.isPreview) return void res.status(404).end();
  const ticket = readTicket(String(req.query.ticket ?? ""), config.coding.previewSecret ?? "", process.env.VERCEL_GIT_COMMIT_REF);
  if (!ticket) return void page("This link has expired", "Preview links work for 5 minutes. Go back to the Coding desk and press Open preview again.");

  try {
    let user = await findUserByEmail(ticket.email);
    if (!user) {
      // The ticket proves they're an admin on the live Hub, so they're added here as one directly (not through
      // sign-up, whose domain rules belong to the test database). No password: this link is how they sign in.
      await getOrm().insert(users).values({
        id: newId(), email: ticket.email, name: ticket.name || ticket.email, emailVerified: true, role: "admin", status: "active", addedBy: "desk-preview",
      }).onConflictDoNothing();
      user = await findUserByEmail(ticket.email);
    }
    if (!user) return void page("Couldn't sign you in", "The preview couldn't create your account on the test database.");
    if (user.role !== "admin" || user.status === "removed") {
      return void page("Not an admin here", `${ticket.email} isn't an active admin on the test database. Run npm run preview:setup for it, or open the preview with an admin account.`);
    }

    for (const client of ["hub", "admin"] as const) {
      const ctx = await getAuth(client).$context;
      const session = await ctx.internalAdapter.createSession(user.id);
      const cookie = ctx.authCookies.sessionToken;
      res.append("Set-Cookie", await serializeSignedCookie(cookie.name, session.token, ctx.secret, cookie.attributes));
    }
    logger.info("desk preview: signed in", { email: ticket.email, branch: ticket.branch });
    res.redirect(302, safePath(req.query.to));
  } catch (e) {
    // Only someone with a fresh signed link from a live admin gets here, so the real reason is shown.
    const why = String((e as Error)?.message ?? e).slice(0, 500);
    logger.error("desk preview: sign-in failed", { email: ticket.email, branch: ticket.branch, error: why, stack: String((e as Error)?.stack ?? "").slice(0, 1500) });
    res.removeHeader("Set-Cookie");
    page("Couldn't sign you in to the preview", `${why} (this preview runs on the test database; its logs have the details).`);
  }
});
