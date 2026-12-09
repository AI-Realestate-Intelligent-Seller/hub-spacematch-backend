// A plain, tidy PDF from simple Markdown (what the assistant writes): # headings, paragraphs, - and 1. lists,
// **bold** lines, "---" rules and | tables | (drawn as aligned text). Letter size, Helvetica, page numbers.
// pdf-lib's standard fonts only cover Latin-1, so other characters are swapped or dropped.
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from "pdf-lib";

const PAGE = { width: 612, height: 792, margin: 56 };
const INK = rgb(0.12, 0.1, 0.08);
const MUTED = rgb(0.42, 0.38, 0.33);
const ACCENT = rgb(0.47, 0.31, 0.12);

const SWAPS: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "...", "•": "-", "→": "->", "✓": "v", "×": "x", " ": " " };
/** Text the standard fonts can draw. */
export function latin(text: string): string {
  return [...text].map(c => SWAPS[c] ?? c).filter(c => c === "\n" || (c >= " " && c.charCodeAt(0) <= 0xff)).join("");
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
      if (line) lines.push(line);
      // A single word longer than the line: cut it.
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > width) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut--;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

export async function markdownPdf(title: string, markdown: string): Promise<{ bytes: Uint8Array; pages: number }> {
  const doc = await PDFDocument.create();
  doc.setTitle(latin(title));
  doc.setCreator("SpaceMatch Hub");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = PAGE.width - PAGE.margin * 2;
  let page: PDFPage = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;

  const room = (needed: number) => {
    if (y - needed >= PAGE.margin) return;
    page = doc.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - PAGE.margin;
  };
  const write = (text: string, o: { font?: PDFFont; size?: number; color?: ReturnType<typeof rgb>; indent?: number; gap?: number; prefix?: string } = {}) => {
    const font = o.font ?? regular;
    const size = o.size ?? 11;
    const indent = o.indent ?? 0;
    const lead = size * 1.4;
    const lines = wrap(latin(text), font, size, width - indent);
    lines.forEach((line, i) => {
      room(lead);
      if (i === 0 && o.prefix) page.drawText(o.prefix, { x: PAGE.margin + indent - 14, y: y - size, size, font: regular, color: o.color ?? INK });
      page.drawText(line, { x: PAGE.margin + indent, y: y - size, size, font, color: o.color ?? INK });
      y -= lead;
    });
    y -= o.gap ?? 4;
  };

  write(title, { font: bold, size: 20, color: ACCENT, gap: 2 });
  page.drawLine({ start: { x: PAGE.margin, y }, end: { x: PAGE.width - PAGE.margin, y }, thickness: 1, color: ACCENT });
  y -= 14;

  const plain = (s: string) => s.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)");
  let table: string[][] = [];
  const flushTable = () => {
    if (!table.length) return;
    const cols = Math.max(...table.map(r => r.length));
    const colWidth = width / cols;
    table.forEach((row, r) => {
      const font = r === 0 ? bold : regular;
      const cells = Array.from({ length: cols }, (_, c) => wrap(latin(plain(row[c] ?? "")), font, 9.5, colWidth - 6));
      const height = Math.max(...cells.map(c => c.length)) * 13 + 4;
      room(height);
      cells.forEach((lines, c) => lines.forEach((line, i) => page.drawText(line, { x: PAGE.margin + c * colWidth, y: y - 10 - i * 13, size: 9.5, font, color: INK })));
      y -= height;
      if (r === 0) { page.drawLine({ start: { x: PAGE.margin, y: y + 2 }, end: { x: PAGE.width - PAGE.margin, y: y + 2 }, thickness: 0.5, color: MUTED }); }
    });
    y -= 8;
    table = [];
  };

  for (const raw of markdown.replace(/\r/g, "").split("\n")) {
    const line = raw.trimEnd();
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue; // the | --- | divider row
      table.push(line.trim().slice(1, -1).split("|").map(c => c.trim()));
      continue;
    }
    flushTable();
    if (!line.trim()) { y -= 6; continue; }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      y -= level === 1 ? 6 : 4;
      write(plain(heading[2]!), { font: bold, size: level === 1 ? 16 : level === 2 ? 14 : 12, color: level <= 2 ? ACCENT : INK, gap: 2 });
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      room(12);
      page.drawLine({ start: { x: PAGE.margin, y: y - 4 }, end: { x: PAGE.width - PAGE.margin, y: y - 4 }, thickness: 0.5, color: MUTED });
      y -= 12;
      continue;
    }
    const bullet = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (bullet) { write(plain(bullet[2]!), { indent: 16 + Math.min(bullet[1]!.length, 8) * 4, prefix: "-", gap: 1 }); continue; }
    const numbered = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
    if (numbered) { write(plain(numbered[3]!), { indent: 18 + Math.min(numbered[1]!.length, 8) * 4, prefix: `${numbered[2]}.`, gap: 1 }); continue; }
    const strong = /^\*\*([^*]+)\*\*:?\s*(.*)$/.exec(line.trim());
    if (strong && !strong[2]) { write(strong[1]!, { font: bold }); continue; }
    write(plain(line));
  }
  flushTable();

  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(`${i + 1} / ${pages.length}`, { x: PAGE.width - PAGE.margin - 30, y: PAGE.margin / 2, size: 8, font: regular, color: MUTED }));
  return { bytes: await doc.save(), pages: pages.length };
}
