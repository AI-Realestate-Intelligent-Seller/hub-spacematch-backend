// CMA report files: the sample-based seller layout printed by Chromium, with one slide per PDF page.
// All Node: runs on Vercel (serverless Chromium) as well as on a worker or a laptop.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type PptxGenJSModule from "pptxgenjs";
import type { CmaComparableRow, CmaReportRow } from "./cma-builder.model.js";
import { hasFixtureAnalysis, type ListingInfo } from "./cma-builder.view.js";
import { withBrowserPage } from "./providers/browser/browser-pool.js";
import { renderReportHtml } from "./report-html.js";
import { canShareComparablePhotos, type ReportAgent, loadReportImages } from "./report-images.js";

export type ReportFormat = "pdf" | "pptx";
export const REPORT_EXPORT_LAYOUT = "sample-report-v6";
// Module-level code here runs at API start-up: keep it to plain values. Files and libraries are looked
// up inside the export functions, so a missing one can only fail an export, never the whole API.
const requireFrom = createRequire(import.meta.url);

/** pdf.js (rasterizes PDF pages for the PowerPoint inside Chromium). Literal `new URL(..., import.meta.url)`
 *  so Vercel's file tracing bundles both files. */
function pdfjsFiles() {
  return [
    new URL("../../../node_modules/pdfjs-dist/build/pdf.min.mjs", import.meta.url),
    new URL("../../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url),
  ] as const;
}

export function reportExportKey(report: CmaReportRow) {
  const revision = report.publishedAt ? "published" : report.updatedAt.getTime();
  const clean = hasFixtureAnalysis(report) ? "-real-comparables" : "";
  return `cma-reports/${report.listingId}/${report.id}-v${report.version}-${revision}-${REPORT_EXPORT_LAYOUT}${clean}`;
}

/** Print the same seller-facing layout used by the in-app preview. */
export async function renderReportPdf(report: CmaReportRow, comps: CmaComparableRow[], listing: ListingInfo, agent?: ReportAgent | null) {
  const images = report.content.showPortalPhotos === false ? {} : await loadReportImages(report, canShareComparablePhotos(report) ? comps : [], 5000);
  const html = await renderReportHtml({ report, comps, listing, audience: "seller", preview: !report.publishedAt, images, agent });
  return withBrowserPage({ allowedHosts: [], signal: AbortSignal.timeout(90_000), label: "cma-pdf", timeoutMs: 60_000 }, async ({ page }) => {
    await page.setContent(html, { waitUntil: "load" });
    return page.pdf({ printBackground: true, preferCSSPageSize: true });
  });
}

export async function renderReportPowerPoint(pdf: Buffer) {
  // Use the CommonJS export because the package's ES build cannot be loaded by plain Node.
  const PptxGenJS = requireFrom("pptxgenjs") as typeof PptxGenJSModule.default;
  const [lib, worker] = await Promise.all(pdfjsFiles().map(file => readFile(file, "utf8")));
  const images = await withBrowserPage({ allowedHosts: [], signal: AbortSignal.timeout(100_000), label: "cma-pptx", timeoutMs: 90_000 }, async ({ page }) => {
    // reference.preview_pptx: each PDF page as a picture (1.5× scale) on a 13.33 × 7.5 in slide.
    await page.setContent("<!doctype html><title>render</title>");
    // Passed as a string: a compiled function can carry bundler helpers (e.g. tsx's __name) that don't
    // exist inside the page.
    return (await page.evaluate(`(async ({ lib, worker, data }) => {
      const url = code => URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      const pdfjs = await import(url(lib));
      pdfjs.GlobalWorkerOptions.workerSrc = url(worker);
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      const file = await pdfjs.getDocument({ data: bytes, isEvalSupported: false }).promise;
      const out = [];
      for (let i = 1; i <= file.numPages; i++) {
        const pg = await file.getPage(i);
        const viewport = pg.getViewport({ scale: 1.5 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await pg.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
        out.push({ png: canvas.toDataURL("image/png"), w: viewport.width, h: viewport.height });
      }
      return out;
    })(${JSON.stringify({ lib, worker, data: pdf.toString("base64") })})`)) as { png: string; w: number; h: number }[];
  });
  const deck = new PptxGenJS();
  deck.layout = "LAYOUT_WIDE"; // 13.333 × 7.5 in
  for (const img of images) {
    const scale = Math.min(13.333 / img.w, 7.5 / img.h);
    const w = img.w * scale;
    const h = img.h * scale;
    deck.addSlide().addImage({ data: img.png, x: (13.333 - w) / 2, y: (7.5 - h) / 2, w, h });
  }
  return (await deck.write({ outputType: "nodebuffer", compression: true })) as Buffer;
}
