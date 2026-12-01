// Agent-branded 6x11 seller postcards as PDFs, for Lob. Server copy of the Hub's browser builder
// (frontend/src/lib/mailerBuilder.ts): the base card PDF (frontend public/mailers/<design>.pdf) gets the agent's
// name, phone, license line and photo, the homeowner's name and street, and a vector QR code to /v/<code>.
// Assets are read from the frontend over HTTP (APP_URL), exactly the files the browser builder uses.
// Worker only (pdf-lib + fonts are heavy): import this file lazily.
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, popGraphicsState, pushGraphicsState, rgb, setCharacterSpacing } from "pdf-lib";
import QRCode from "qrcode";
import { config } from "../../config/index.js";

export type CardHome = { code: string; nameLine: string; who: string; mailAddr: string; mailCity: string; mailState: string; mailZip: string; propShort: string };
export type CardAgent = { name: string; email: string; phone: string };

type TextZone = {
  type: "text";
  tpl: string;
  align: "left" | "right";
  x: number;
  y: number;
  size: number;
  maxw: number;
  font: "pf" | "pf-i" | "m300" | "m400" | "m500" | "m600";
  color: [number, number, number];
  spacing: number;
  upper: boolean;
};
type Zone = TextZone | { type: "qr"; x: number; y: number; w: number; h: number } | { type: "photo"; x: number; y: number; w: number; h: number };

const TEAM_LIC = "475.163662";
export const MAIL_PHONE = "(773) 985-7153";
const OFFICE_ADDRESS = "2822 Central St., Evanston, IL 60201";
const FONTS = ["Playfair-400", "Playfair-400i", "Mada-300", "Mada-400", "Mada-500", "Mada-600"];
const FONT_KEYS = ["pf", "pf-i", "m300", "m400", "m500", "m600"] as const;
// Lob prints the recipient block itself, so its cards leave the Hub's own address lines off.
const ADDRESS_TPLS = new Set(["{nameLine}", "{addr1}", "{addr2}"]);

export const agentSlug = (name: string) =>
  name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

export function licLine(name: string, lic: string) {
  if (!lic) return `${name}, broker · Team leader Michael Kang, Illinois licensed broker #${TEAM_LIC}.`;
  if (lic.startsWith(TEAM_LIC))
    return name === "Michael Kang" ? `Michael Kang, Illinois licensed broker #${TEAM_LIC}, team leader.` : `${name}, broker · Team leader Michael Kang, Illinois licensed broker #${TEAM_LIC}.`;
  return `${name}, Illinois licensed broker #${lic}. Team leader Michael Kang, #${TEAM_LIC}.`;
}

/** Real Broker wording from Nov 9, 2026 (Chicago date). */
function brokerage() {
  const chicago = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  return chicago >= "2026-11-09" ? "SpaceMatch Inc. is a team of Real Broker, LLC" : "SpaceMatch Inc.";
}

// ---------- Assets (cached per process) ----------

const cache = new Map<string, Promise<Uint8Array>>();
function load(path: string): Promise<Uint8Array> {
  const url = /^https?:/.test(path) ? path : `${config.appUrl}${path}`;
  let p = cache.get(url);
  if (!p) {
    p = fetch(url, { signal: AbortSignal.timeout(30_000) }).then(async r => {
      if (!r.ok) throw new Error(`Couldn't load ${path} (${r.status})`);
      const type = r.headers.get("content-type") ?? "";
      // A dev server answers unknown paths with index.html: that's a missing file, not a card.
      if (type.includes("text/html")) throw new Error(`Couldn't load ${path} (not found)`);
      return new Uint8Array(await r.arrayBuffer());
    });
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return p;
}
const json = async <T>(p: string) => JSON.parse(new TextDecoder().decode(await load(p))) as T;
const meta = () =>
  Promise.all([json<Record<string, Zone[][]>>("/mailers/zones.json"), json<Record<string, { name: string; lic: string }>>("/mailers/agents.json")]);

// QR modules → one SVG path (horizontal runs), drawn as vector so it prints sharp at any size.
function qrPath(url: string): { d: string; n: number } {
  const q = QRCode.create(url, { errorCorrectionLevel: "M" });
  const n = q.modules.size;
  const data = q.modules.data;
  let d = "";
  for (let y = 0; y < n; y++) {
    let x = 0;
    while (x < n) {
      if (data[y * n + x]) {
        const start = x;
        while (x < n && data[y * n + x]) x++;
        d += `M${start} ${y}h${x - start}v1h${start - x}z`;
      } else x++;
    }
  }
  return { d, n };
}

/**
 * One home's card as two one-page PDFs (front, back), the way Lob wants them.
 * qrQuery: only for the agent's own copy ("?d=value&a=slug" → the sample page, never a homeowner scan).
 */
export async function buildCard(i: { design: string; agent: CardAgent; home: CardHome; qrQuery?: string }): Promise<{ front: Uint8Array; back: Uint8Array }> {
  const [zones, agents] = await meta();
  const design = zones[i.design];
  if (!design) throw new Error(`No layout for the "${i.design}" card`);
  const slug = agentSlug(i.agent.name);
  const info = agents[slug];
  const [base, photo, ...fontBytes] = await Promise.all([
    load(`/mailers/${i.design}.pdf`),
    info ? load(`/mailers/agents/${slug}.jpg`).catch(() => null) : Promise.resolve(null),
    ...FONTS.map(f => load(`/mailers/fonts/${f}.ttf`)),
  ]);
  const vals: Record<string, string> = {
    name: i.agent.name,
    first: i.agent.name.split(" ")[0] ?? i.agent.name,
    phone: i.agent.phone || MAIL_PHONE,
    email: i.agent.email,
    licLine: licLine(i.agent.name, info?.lic ?? ""),
    brokerLine: `${brokerage()} · ${OFFICE_ADDRESS} · Office ${MAIL_PHONE} · spacematchinc.com`,
    who: i.home.who,
    prop: i.home.propShort,
    code: i.home.code,
    nameLine: i.home.nameLine,
    addr1: i.home.mailAddr,
    addr2: `${i.home.mailCity} ${i.home.mailState} ${i.home.mailZip}`.replace(/\s+/g, " ").trim(),
  };
  const fill = (tpl: string) => tpl.replace(/\{(\w+)\}/g, (_, k: string) => vals[k] ?? "");
  const qr = qrPath(`${config.appUrl}/v/${i.home.code}${i.qrQuery ?? ""}`);

  const side = async (n: 0 | 1) => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const fonts = Object.fromEntries(await Promise.all(FONT_KEYS.map(async (k, j) => [k, await doc.embedFont(fontBytes[j]!, { subset: true })] as const)));
    const [page] = await doc.embedPdf(base, [n]);
    const img = photo ? await doc.embedJpg(photo).catch(() => null) : null;
    const W = page!.width;
    const H = page!.height;
    const p = doc.addPage([W, H]);
    p.drawPage(page!, { x: 0, y: 0, width: W, height: H });
    for (const z of design[n] ?? []) {
      if (z.type === "qr") {
        p.drawSvgPath(qr.d, { x: z.x, y: z.y + z.h, scale: z.w / qr.n, color: rgb(0.04, 0.04, 0.04) });
      } else if (z.type === "photo") {
        if (img) p.drawImage(img, { x: z.x, y: z.y, width: z.w, height: z.h });
      } else {
        if (ADDRESS_TPLS.has(z.tpl)) continue;
        let t = fill(z.tpl).trim();
        if (!t) continue;
        if (z.upper) t = t.toUpperCase();
        const font = fonts[z.font]!;
        let size = z.size;
        const width = (s: string, sz: number) => font.widthOfTextAtSize(s, sz) + z.spacing * (sz / z.size) * s.length;
        while (width(t, size) > z.maxw && size > z.size * 0.72) size -= 0.25;
        while (width(t, size) > z.maxw && t.length > 4) t = `${t.slice(0, -2).trimEnd()}…`;
        const x = z.align === "right" ? z.x - width(t, size) : z.x;
        const sp = z.spacing * (size / z.size);
        if (sp) p.pushOperators(pushGraphicsState(), setCharacterSpacing(sp));
        p.drawText(t, { x, y: z.y, size, font, color: rgb(z.color[0], z.color[1], z.color[2]) });
        if (sp) p.pushOperators(setCharacterSpacing(0), popGraphicsState());
      }
    }
    doc.setTitle(`SpaceMatch seller mailer · ${i.agent.name}`);
    return doc.save();
  };
  const [front, back] = await Promise.all([side(0), side(1)]);
  return { front, back };
}
