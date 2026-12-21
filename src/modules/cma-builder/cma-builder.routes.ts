import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as c from "./cma-builder.controller.js";

// ---------- /api/v1/listings/:id/cma (signed in; the listing's agent or admins/ops) ----------
export const cmaListingRoutes = Router();
cmaListingRoutes.use("/:id/cma", requireAuth);
cmaListingRoutes.get("/:id/cma/providers", c.providers); //    GET  /listings/:id/cma/providers
cmaListingRoutes.get("/:id/cma/defaults", c.defaults); //      GET  /listings/:id/cma/defaults   (request dialog prefill)
cmaListingRoutes.post("/:id/cma/request", c.request); //       POST /listings/:id/cma/request    → 202 { id, status }
cmaListingRoutes.get("/:id/cma/status", c.status); //          GET  /listings/:id/cma/status
cmaListingRoutes.get("/:id/cma/history", c.history); //        GET  /listings/:id/cma/history?limit&offset
cmaListingRoutes.get("/:id/cma/context", c.context); //        GET  /listings/:id/cma/context    (marketing numbers, not valuation)
cmaListingRoutes.get("/:id/cma/facts", c.facts); //            GET  /listings/:id/cma/facts      (published facts for the AI plan)
cmaListingRoutes.get("/:id/cma/shares", c.shares); //         GET    /listings/:id/cma/shares   (viewers + who can be added)
cmaListingRoutes.post("/:id/cma/shares", c.share); //          POST   /listings/:id/cma/shares   { emails } view-only access
cmaListingRoutes.delete("/:id/cma/shares/:email", c.unshare); // DELETE /listings/:id/cma/shares/:email
cmaListingRoutes.get("/:id/cma/report-link", c.reportLink); //     GET  /listings/:id/cma/report-link (seller's /report/<token> + opens)
cmaListingRoutes.post("/:id/cma/report-link", c.createReportLink); // POST /listings/:id/cma/report-link (make it for an older published CMA)
cmaListingRoutes.get("/:id/cma", c.current); //                GET  /listings/:id/cma

// ---------- /api/v1/cma-reports/:id (one report version; "/cma/:id" is the older request queue) ----------
export const cmaReportRoutes = Router();
cmaReportRoutes.use(requireAuth);
cmaReportRoutes.get("/", c.listRequests);
// CMAs other agents shared with me (view only). Before "/:id".
cmaReportRoutes.get("/shared", c.sharedWithMe);
cmaReportRoutes.get("/shared/:listingId", c.sharedView);
cmaReportRoutes.get("/shared/:listingId/preview", c.sharedPreview);
cmaReportRoutes.get("/shared/:listingId/pdf", c.sharedPdf);
cmaReportRoutes.get("/:id", c.get);
cmaReportRoutes.patch("/:id", c.update);
cmaReportRoutes.get("/:id/comparables", c.comparables);
cmaReportRoutes.post("/:id/comparables", c.addComparable);
cmaReportRoutes.post("/:id/comparables/enrich", c.enrichComparables);
cmaReportRoutes.get("/:id/comparables/enrich", c.comparableEnrichmentStatus);
cmaReportRoutes.put("/:id/comparables/selection", c.selection);
cmaReportRoutes.patch("/:id/comparables/:comparableId", c.updateComparable);
cmaReportRoutes.delete("/:id/comparables/:comparableId", c.removeComparable);
cmaReportRoutes.post("/:id/import", c.importCsv);
cmaReportRoutes.post("/:id/calculate", c.calculate);
cmaReportRoutes.post("/:id/publish", c.publish);
cmaReportRoutes.post("/:id/revise", c.revise);
cmaReportRoutes.post("/:id/refresh", c.refresh);
cmaReportRoutes.post("/:id/retry", c.retry);
cmaReportRoutes.post("/:id/cancel", c.cancel);
cmaReportRoutes.post("/:id/approval", c.approval); // admins: { approve } a CMA over the monthly limit
cmaReportRoutes.get("/:id/preview", c.preview); //   HTML report (sandboxed)
cmaReportRoutes.get("/:id/pdf", c.pdf); //           { status: ready|rendering, url }; ?view=1 = open it in a tab (waits, then shows the file)

// ---------- /api/v1/portal/:token/cma (seller link, public: published data only) ----------
export const cmaSellerRoutes = Router();
cmaSellerRoutes.get("/:token/cma", c.sellerCma);
cmaSellerRoutes.get("/:token/cma/report", c.sellerReport);
cmaSellerRoutes.get("/:token/cma/pdf", c.sellerPdf);

// ---------- /api/v1/public/report/:token (the seller's private report link; no sign-in) ----------
export const cmaReportLinkRoutes = Router();
cmaReportLinkRoutes.get("/:token", c.publicReport);
cmaReportLinkRoutes.get("/:token/html", c.publicReportHtml);
cmaReportLinkRoutes.get("/:token/pdf", c.publicReportPdf);
cmaReportLinkRoutes.post("/:token/open", c.reportOpened);
