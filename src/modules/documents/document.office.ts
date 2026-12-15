// Word (.docx) and Excel (.xlsx) files for the person, written as Office Open XML and zipped (jszip): no Office
// library needed. Word files come from the same simple Markdown as the PDFs (# headings, paragraphs, - and 1. lists,
// **bold**, *italic*, `code`, "---" rules and | tables |); Excel files from sheets of rows. Formulas ("=SUM(B2:B9)")
// are kept as formulas.
import JSZip from "jszip";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOC_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Text safe inside XML: escaped, without the control characters XML forbids. */
export function xml(text: string): string {
  return text
    .replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function zip(files: Record<string, string>): Promise<Buffer> {
  const z = new JSZip();
  for (const [path, body] of Object.entries(files)) z.file(path, body);
  return z.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// ------------------------------------------------------------------ Word

type Run = { text: string; bold?: boolean; italic?: boolean; code?: boolean };

/** **bold**, *italic* / _italic_ and `code` inside a line. */
export function runs(line: string, base: Omit<Run, "text"> = {}): Run[] {
  const out: Run[] = [];
  const re = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    if (m.index > last) out.push({ ...base, text: line.slice(last, m.index) });
    const t = m[0];
    if (t.startsWith("**") || t.startsWith("__")) out.push({ ...base, text: t.slice(2, -2), bold: true });
    else if (t.startsWith("`")) out.push({ ...base, text: t.slice(1, -1), code: true });
    else out.push({ ...base, text: t.slice(1, -1), italic: true });
    last = m.index + t.length;
  }
  if (last < line.length) out.push({ ...base, text: line.slice(last) });
  return out.filter(r => r.text);
}

function run(r: Run, size?: number): string {
  const props = [
    r.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : "",
    r.bold ? "<w:b/>" : "",
    r.italic ? "<w:i/>" : "",
    size ? `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` : "",
  ].join("");
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${xml(r.text)}</w:t></w:r>`;
}

function para(content: Run[], opts: { size?: number; before?: number; after?: number; indent?: number; hanging?: number; rule?: boolean; keepNext?: boolean } = {}): string {
  const p = [
    opts.keepNext ? "<w:keepNext/>" : "",
    opts.rule ? '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>' : "",
    `<w:spacing w:before="${opts.before ?? 0}" w:after="${opts.after ?? 120}"/>`,
    opts.indent ? `<w:ind w:left="${opts.indent}" w:hanging="${opts.hanging ?? 0}"/>` : "",
  ].join("");
  return `<w:p><w:pPr>${p}</w:pPr>${content.map(r => run(r, opts.size)).join("")}</w:p>`;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
const isDivider = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

function table(rows: string[][]): string {
  const cols = Math.max(...rows.map(r => r.length));
  const width = Math.floor(9360 / cols); // 6.5 inches of text width, in twentieths of a point
  const border = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
  const body = rows.map((row, i) => `<w:tr>${Array.from({ length: cols }, (_, c) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${para(runs(row[c] ?? "", { bold: i === 0 }), { after: 0 })}</w:tc>`).join("")}</w:tr>`).join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders>`
    + `<w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>`
    + `<w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(cols)}</w:tblGrid>${body}</w:tbl>${para([], { after: 0 })}`;
}

const HEADING_SIZES = [36, 30, 26, 24]; // half-points: 18, 15, 13, 12 pt

/** The Markdown as Word paragraphs (body XML). */
export function wordBody(title: string, markdown: string): string {
  const out: string[] = [];
  if (title.trim()) out.push(para([{ text: title.trim(), bold: true }], { size: 44, after: 240, keepNext: true }));
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();
    if (!line.trim()) continue;
    if (/^\s*\|/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) {
        if (!isDivider(lines[i]!)) rows.push(cells(lines[i]!));
        i++;
      }
      i--;
      if (rows.length) out.push(table(rows));
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push(para([], { rule: true, after: 120 })); continue; }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      out.push(para(runs(heading[2]!, { bold: true }), { size: HEADING_SIZES[heading[1]!.length - 1], before: 240, after: 120, keepNext: true }));
      continue;
    }
    const bullet = /^(\s*)[-*•]\s+(.*)$/.exec(line);
    if (bullet) {
      const depth = Math.min(3, Math.floor(bullet[1]!.length / 2));
      out.push(para([{ text: "•\t" }, ...runs(bullet[2]!)], { indent: 720 + depth * 360, hanging: 360, after: 60 }));
      continue;
    }
    const numbered = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
    if (numbered) {
      const depth = Math.min(3, Math.floor(numbered[1]!.length / 2));
      out.push(para([{ text: `${numbered[2]}.\t` }, ...runs(numbered[3]!)], { indent: 720 + depth * 360, hanging: 360, after: 60 }));
      continue;
    }
    out.push(para(runs(line)));
  }
  return out.join("");
}

export async function markdownDocx(title: string, markdown: string): Promise<Buffer> {
  const document = `${HEAD}<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${wordBody(title, markdown)}`
    + `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const styles = `${HEAD}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>`
    + `<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`;
  return zip({
    "[Content_Types].xml": `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
      + `<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`
      + `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    "_rels/.rels": `${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${DOC_REL}/styles" Target="styles.xml"/></Relationships>`,
    "word/document.xml": document,
    "word/styles.xml": styles,
  });
}

// ------------------------------------------------------------------ Excel

export type Cell = string | number | boolean | null;
export type Sheet = { name: string; rows: Cell[][] };

/** A, B, …, Z, AA, … for a 0-based column index. */
export function column(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Excel's sheet name rules: 1-31 characters, none of []:*?/\, unique in the workbook. */
export function sheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw, i) => {
    const base = raw.replace(/[[\]:*?/\\]/g, " ").replace(/^'+|'+$/g, "").trim().slice(0, 31) || `Sheet${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - String(n).length - 1)} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

function cellXml(value: Cell, ref: string, header: boolean): string {
  const style = header ? ' s="1"' : "";
  if (value === null || value === "") return "";
  if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}"${style}><v>${value}</v></c>`;
  if (typeof value === "boolean") return `<c r="${ref}"${style} t="b"><v>${value ? 1 : 0}</v></c>`;
  const text = String(value);
  if (!header && /^=[^=]/.test(text)) return `<c r="${ref}"${style}><f>${xml(text.slice(1))}</f></c>`;
  if (!header && /^-?\d+(\.\d+)?$/.test(text) && text.length < 16 && !/^-?0\d/.test(text)) return `<c r="${ref}"${style}><v>${text}</v></c>`;
  return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>`;
}

function sheetXml(rows: Cell[][]): string {
  const cols = Math.max(1, ...rows.map(r => r.length));
  const widths = Array.from({ length: cols }, (_, c) => Math.min(60, Math.max(8, ...rows.slice(0, 200).map(r => String(r[c] ?? "").length + 2))));
  const data = rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cellXml(v, `${column(c)}${r + 1}`, r === 0)).join("")}</row>`).join("");
  return `${HEAD}<worksheet xmlns="${S}" xmlns:r="${R}"><sheetViews><sheetView workbookViewId="0">`
    + (rows.length > 1 ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : "")
    + `</sheetView></sheetViews><cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`
    + `<sheetData>${data}</sheetData></worksheet>`;
}

export async function workbookXlsx(sheets: Sheet[]): Promise<Buffer> {
  const names = sheetNames(sheets.map(s => s.name));
  const files: Record<string, string> = {
    "[Content_Types].xml": `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
      + `<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
      + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
      + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")
      + "</Types>",
    "_rels/.rels": `${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${HEAD}<workbook xmlns="${S}" xmlns:r="${R}"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>`
      + '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>',
    "xl/_rels/workbook.xml.rels": `${HEAD}<Relationships xmlns="${PKG}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${DOC_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}`
      + `<Relationship Id="rId${sheets.length + 1}" Type="${DOC_REL}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `${HEAD}<styleSheet xmlns="${S}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
  };
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(s.rows); });
  return zip(files);
}
