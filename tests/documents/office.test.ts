import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";
import { column, markdownDocx, runs, sheetNames, workbookXlsx, xml } from "../../src/modules/documents/document.office.js";

test("Word: Markdown becomes sized headings, bold/italic runs, lists and a table; text is escaped", async () => {
  const bytes = await markdownDocx("Oak St", "# Summary\nThe **12 Oak St** home is *bright* & <new>.\n- one\n1. first\n\n| Room | Size |\n|---|---|\n| Kitchen | 12x14 |");
  const zip = await JSZip.loadAsync(bytes);
  for (const part of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/_rels/document.xml.rels"]) assert.ok(zip.file(part), part);
  const doc = await zip.file("word/document.xml")!.async("string");
  assert.match(doc, /<w:sz w:val="36"\/>.*Summary/); // "# " heading at 18 pt
  assert.match(doc, /<w:b\/><\/w:rPr><w:t xml:space="preserve">12 Oak St/);
  assert.match(doc, /<w:i\/><\/w:rPr><w:t xml:space="preserve">bright/);
  assert.ok(doc.includes("&amp; &lt;new&gt;") && doc.includes("<w:tbl>") && doc.includes("Kitchen"));
  assert.ok(!doc.includes("|---|"));
});

test("Excel: sheets, bold header, numbers, formulas, safe sheet names", async () => {
  const bytes = await workbookXlsx([{ name: "Comps: Q1/Q2", rows: [["Address", "Price"], ["12 Oak St", 425000], ["9 Elm", "399000"], ["Total", "=SUM(B2:B3)"]] }, { name: "Comps: Q1/Q2", rows: [["x"]] }]);
  const zip = await JSZip.loadAsync(bytes);
  const book = await zip.file("xl/workbook.xml")!.async("string");
  assert.ok(book.includes('name="Comps  Q1 Q2"') && book.includes('name="Comps  Q1 Q2 2"'));
  const sheet = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
  assert.ok(sheet.includes('<c r="A1" s="1" t="inlineStr">'));
  assert.ok(sheet.includes('<c r="B2"><v>425000</v></c>') && sheet.includes('<c r="B3"><v>399000</v></c>'));
  assert.ok(sheet.includes('<c r="B4"><f>SUM(B2:B3)</f></c>'));
  assert.equal(column(0), "A");
  assert.equal(column(25), "Z");
  assert.equal(column(26), "AA");
  assert.deepEqual(sheetNames(["", "a".repeat(40)]), ["Sheet1", "a".repeat(31)]);
  assert.equal(xml("a\u0000b<"), "ab&lt;");
  assert.deepEqual(runs("x **b** `c`").map(r => [r.text, Boolean(r.bold), Boolean(r.code)]), [["x ", false, false], ["b", true, false], [" ", false, false], ["c", false, true]]);
});

test("Download links: a signed token names the owner's file, for 7 days, for that id only", async () => {
  process.env.AUTH_SECRET ??= "test-secret-for-document-links-0123456789";
  const { linkToken, readToken } = await import("../../src/modules/documents/document.routes.js");
  const now = Date.UTC(2026, 11, 15);
  const t = linkToken("user-a", "abcdEFGH12345678", "docx", now);
  assert.deepEqual(readToken(t, "abcdEFGH12345678", now + 86_400_000), { userId: "user-a", ext: "docx" });
  assert.equal(readToken(t, "otherIDotherID12", now), null); // another file
  assert.equal(readToken(t, "abcdEFGH12345678", now + 8 * 86_400_000), null); // expired
  const [payload] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ u: "user-b", i: "abcdEFGH12345678", e: "docx", x: 9e9 })).toString("base64url");
  assert.equal(readToken(`${forged}.${t.split(".")[1]}`, "abcdEFGH12345678", now), null); // owner changed: signature fails
  assert.equal(readToken(`${payload}.bad`, "abcdEFGH12345678", now), null);
});

test("Preview pages: content escaped, headings/lists/tables kept, sheets as tables, formulas marked", async () => {
  const { previewPage, markdownHtml } = await import("../../src/modules/documents/document.preview.js");
  const html = markdownHtml("## Rooms\nThe **Oak** home <script>alert(1)</script>\n- one\n1. first\n\n| Room | Size |\n|---|---|\n| Kitchen | 12x14 |");
  assert.ok(html.includes("<h3>Rooms</h3>") && html.includes("<strong>Oak</strong>") && html.includes("<ul><li>one</li></ul>") && html.includes("<ol><li>first</li></ol>"));
  assert.ok(html.includes("&lt;script&gt;") && !html.includes("<script>"));
  assert.ok(html.includes("<th>Room</th>") && html.includes("<td>12x14</td>"));
  const page = previewPage({ kind: "sheets", title: "Comps", sheets: [{ name: "Q1 <b>", rows: [["Address", "Price"], ["12 Oak", 425000], ["Total", "=SUM(B2:B2)"]] }] },
    { name: "comps.xlsx", downloadUrl: "/api/v1/documents/abc?name=comps.xlsx&t=x\"y" });
  assert.ok(page.includes("<h2>Q1 &lt;b&gt;</h2>") && page.includes('class="num">425,000') && page.includes('class="formula"'));
  assert.ok(page.includes('href="/api/v1/documents/abc?name=comps.xlsx&amp;t=x&quot;y"') && !page.includes("<script"));
});
