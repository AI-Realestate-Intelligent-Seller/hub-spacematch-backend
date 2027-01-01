// The listing presentation (Pre-Listing Package, Appointment Deck, Full Master Deck) made on the server, so Kohda can hand
// it over in the chat and in Slack. The same pages and layout as /presentations makes in the browser
// (frontend/src/lib/deckBuilder.ts): change both. The blank PDFs and fonts are the Hub's own public files (/decks/…).
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, type PDFFont, type PDFPage, popGraphicsState, pushGraphicsState, type RGB, rgb, setCharacterSpacing } from "pdf-lib";
import { config } from "../../config/index.js";
import { serviceUnavailable } from "../../utils/http-error.js";

export const DECKS = { pre: "Pre-Listing Package", appt: "Appointment Deck", full: "Full Master Deck" } as const;
export type DeckKind = keyof typeof DECKS;
export type DeckInput = { kind: DeckKind; agent: { name: string; email: string; phone: string; title?: string }; seller?: string; address?: string; date?: string };
/** A file under /decks, or null when there is none. */
export type DeckFile = (path: string) => Promise<Uint8Array | null>;

const OFFICE = "spacematchinc.com  ·  2822 Central St., Evanston, IL 60201";
const BROKER = "SpaceMatch Inc.  ·  a team of Real Broker, LLC";
const slugOf = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

const kept = new Map<string, Uint8Array>(); // the shared files: the same for every deck
const hubFile: DeckFile = async path => {
  const hit = kept.get(path);
  if (hit) return hit;
  const res = await fetch(`${config.appUrl}/decks/${path}`, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!res || res.status >= 500) throw serviceUnavailable("The presentation's pages couldn't be loaded. Try again in a minute.");
  // The Hub's web app answers an unknown path with its own page.
  if (!res.ok || res.headers.get("content-type")?.includes("text/html")) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!path.startsWith("agents/")) kept.set(path, bytes);
  return bytes;
};

const prettyDate = (iso?: string) =>
  iso ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${iso}T12:00:00Z`)) : "";

export const deckName = (i: DeckInput) =>
  `SpaceMatch ${DECKS[i.kind].replace(/[^A-Za-z]+/g, "")} ${(i.address || i.seller || i.agent.name).replace(/[^A-Za-z0-9]+/g, " ").trim()}`;

export async function listingDeck(i: DeckInput, file: DeckFile = hubFile): Promise<{ bytes: Uint8Array; pages: number }> {
  const slug = slugOf(i.agent.name);
  const [base, f300, f400, agentPdf] = await Promise.all([
    file(`real/${i.kind}.pdf`), file("fonts/Mada-300.ttf"), file("fonts/Mada-400.ttf"), slug ? file(`agents/${slug}.pdf`) : null,
  ]);
  if (!base || !f300 || !f400) throw serviceUnavailable("The presentation's pages couldn't be loaded. Try again in a minute.");
  const doc = await PDFDocument.load(base);
  doc.registerFontkit(fontkit);
  const light = await doc.embedFont(f300, { subset: true });
  const reg = await doc.embedFont(f400, { subset: true });
  const white = rgb(1, 1, 1);
  const ink = rgb(0.04, 0.04, 0.04);
  const bronze = rgb(0.612, 0.455, 0.204);

  const text = (p: PDFPage, s: string, x: number, y: number, size: number, o: { font?: PDFFont; color?: RGB; opacity?: number; spacing?: number } = {}) => {
    if (!s) return;
    if (o.spacing) p.pushOperators(pushGraphicsState(), setCharacterSpacing(o.spacing));
    p.drawText(s, { x, y, size, font: o.font ?? reg, color: o.color ?? white, opacity: o.opacity ?? 1 });
    if (o.spacing) p.pushOperators(setCharacterSpacing(0), popGraphicsState());
  };
  const width = (s: string, size: number) => reg.widthOfTextAtSize(s, size);
  const contact = [i.agent.name, i.agent.phone, i.agent.email].filter(Boolean).join("  ·  ");

  // Cover: "Prepared for" and the agent's line. What isn't known is a line to write on.
  const cover = doc.getPage(0);
  const fields: [string, number][] = [[i.seller?.trim() || "", 270], [i.address?.trim() || "", 315]];
  if (i.kind !== "pre") fields.push([prettyDate(i.date), 150]);
  let x = 97.5;
  text(cover, "Prepared for", x, 105, 21, { opacity: 0.9 });
  x += width("Prepared for", 21) + 10;
  fields.forEach(([value, blank], k) => {
    if (k > 0) {
      text(cover, "·", x, 105, 21, { opacity: 0.9 });
      x += width("·", 21) + 10;
    }
    if (value) {
      text(cover, value, x, 105, 21, { opacity: 0.95 });
      x += width(value, 21) + 10;
    } else {
      cover.drawLine({ start: { x, y: 102 }, end: { x: x + blank, y: 102 }, thickness: 1, color: white, opacity: 0.5 });
      x += blank + 10;
    }
  });
  text(cover, `PRESENTED BY ${contact}`.toUpperCase(), 97.5, 52, 15, { opacity: 0.7, spacing: 2.6 });

  // "Your agent": their own page (photo and bio) when there is one, else their contact details.
  if (agentPdf) {
    const [page] = await doc.copyPages(await PDFDocument.load(agentPdf), [0]);
    doc.removePage(1);
    doc.insertPage(1, page!);
  } else {
    const p = doc.getPage(1);
    text(p, "YOUR AGENT", 97.5, 690, 18, { color: ink, opacity: 0.72, spacing: 5.8 });
    p.drawLine({ start: { x: 97.5, y: 676 }, end: { x: 156, y: 676 }, thickness: 2.25, color: bronze });
    text(p, i.agent.name.toUpperCase(), 97.5, 560, 60, { font: light, color: ink, spacing: 3 });
    text(p, `${(i.agent.title || "Broker").toUpperCase()}  ·  SPACEMATCH INC.`, 97.5, 515, 17, { color: bronze, spacing: 4 });
    text(p, i.agent.phone, 97.5, 420, 30, { font: light, color: ink });
    text(p, i.agent.email, 97.5, 375, 30, { font: light, color: ink });
    text(p, OFFICE, 97.5, 330, 20, { color: ink, opacity: 0.72 });
    text(p, "SPACEMATCHINC.COM", 97.5, 42, 15, { color: ink, opacity: 0.52, spacing: 3.3 });
  }

  const last = doc.getPage(doc.getPageCount() - 1);
  if (i.kind === "pre") text(last, contact, 1342.5 - width(contact, 17), 118, 17, { color: ink, opacity: 0.8 });
  else {
    const lines: [string, number, number][] = [[i.agent.name, 26, 0.95], [i.agent.phone, 21, 0.9], [i.agent.email, 21, 0.9], [OFFICE, 21, 0.85], [BROKER, 21, 0.75]];
    lines.forEach(([s, size, opacity], k) => text(last, s, 97.5, 272 - k * 44, size, { opacity }));
  }
  doc.setTitle(`${DECKS[i.kind]} — ${i.agent.name}, SpaceMatch Inc.`);
  doc.setAuthor(`${i.agent.name} · SpaceMatch Inc.`);
  return { bytes: await doc.save(), pages: doc.getPageCount() };
}
