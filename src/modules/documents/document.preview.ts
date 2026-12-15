// A browser preview of a Word or Excel file Kohda made, from the content it was made from (kept next to the file as
// <id>.src.json): Markdown as headings, paragraphs, lists and tables; sheets as tables. Everything is escaped (no HTML
// from the content gets through) and the page runs no scripts. PDFs don't need this: the browser shows them.
import type { Cell, Sheet } from "./document.office.js";

export type Source = { kind: "markdown"; title: string; markdown: string } | { kind: "sheets"; title: string; sheets: Sheet[] };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** **bold**, *italic*, `code` inside escaped text. */
function inline(text: string): string {
  return esc(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_m, a?: string, b?: string) => `<strong>${a ?? b}</strong>`)
    .replace(/(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])|(?<![\w_])_([^_\s][^_]*?)_(?![\w_])/g, (_m, a?: string, b?: string) => `<em>${a ?? b}</em>`);
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
const isDivider = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

export function markdownHtml(markdown: string): string {
  const out: string[] = [];
  let list: { tag: "ul" | "ol"; items: string[] } | null = null;
  const flush = () => {
    if (list) out.push(`<${list.tag}>${list.items.map(i => `<li>${i}</li>`).join("")}</${list.tag}>`);
    list = null;
  };
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();
    if (/^\s*\|/.test(line)) {
      flush();
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]!); i++) if (!isDivider(lines[i]!)) rows.push(cells(lines[i]!));
      i--;
      const [head, ...body] = rows;
      out.push(`<table>${head ? `<thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join("")}</tr></thead>` : ""}`
        + `<tbody>${body.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if ((bullet || numbered) && !/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      const tag = numbered ? "ol" : "ul";
      if (list && list.tag !== tag) flush();
      list ??= { tag, items: [] };
      list.items.push(inline((bullet ?? numbered)![1]!));
      continue;
    }
    flush();
    if (!line.trim()) continue;
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push("<hr>"); continue; }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    out.push(heading ? `<h${heading[1]!.length + 1}>${inline(heading[2]!)}</h${heading[1]!.length + 1}>` : `<p>${inline(line)}</p>`);
  }
  flush();
  return out.join("\n");
}

const cellText = (v: Cell) => (v === null ? "" : typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: 10 }) : String(v));

export function sheetsHtml(sheets: Sheet[]): string {
  return sheets.map(s => {
    const [head, ...body] = s.rows;
    const td = (v: Cell) => {
      const text = cellText(v);
      const formula = typeof v === "string" && /^=[^=]/.test(v);
      return `<td${typeof v === "number" ? ' class="num"' : formula ? ' class="formula" title="Formula: Excel works it out when the file is opened"' : ""}>${esc(text)}</td>`;
    };
    return `<h2>${esc(s.name)}</h2><table>${head ? `<thead><tr>${head.map(c => `<th>${esc(cellText(c))}</th>`).join("")}</tr></thead>` : ""}`
      + `<tbody>${body.map(r => `<tr>${r.map(td).join("")}</tr>`).join("")}</tbody></table>`;
  }).join("\n");
}

/** The whole preview page. */
export function previewPage(src: Source, file: { name: string; downloadUrl: string }): string {
  const what = src.kind === "sheets" ? "Excel spreadsheet" : "Word document";
  const body = src.kind === "sheets" ? sheetsHtml(src.sheets) : `<h1>${esc(src.title)}</h1>\n${markdownHtml(src.markdown)}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Preview: ${esc(file.name)}</title><style>
body{margin:0;background:#f4efe7;color:#26221d;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Calibri,Arial,sans-serif}
header{position:sticky;top:0;display:flex;gap:12px;align-items:center;justify-content:space-between;padding:10px 20px;background:#26221d;color:#fff}
header span{font-size:13px;opacity:.85}header a{padding:7px 14px;border-radius:8px;background:#c8863a;color:#fff;font-weight:600;text-decoration:none}
main{max-width:860px;margin:24px auto;padding:40px 48px;background:#fff;border-radius:6px;box-shadow:0 2px 14px rgb(0 0 0/8%)}
h1{font-size:26px;margin:0 0 18px}h2{font-size:21px;margin:26px 0 10px}h3{font-size:17px;margin:22px 0 8px}h4,h5{font-size:15px;margin:18px 0 6px}
table{border-collapse:collapse;margin:12px 0;font-size:14px;width:100%}th,td{border:1px solid #d9d2c7;padding:5px 9px;text-align:left;vertical-align:top}
th{background:#f4efe7}td.num{text-align:right;font-variant-numeric:tabular-nums}td.formula{color:#6d6052;font-family:Consolas,monospace;font-size:13px}
code{padding:1px 4px;border-radius:4px;background:#f4efe7;font-family:Consolas,monospace;font-size:.9em}hr{border:0;border-top:1px solid #d9d2c7}
@media (max-width:700px){main{margin:0;padding:24px 18px;border-radius:0}}
</style></head><body><header><span>Preview of the ${what} <strong>${esc(file.name)}</strong> · the downloaded file may look slightly different</span>
<a href="${esc(file.downloadUrl)}">Download</a></header><main>${body}</main></body></html>`;
}
