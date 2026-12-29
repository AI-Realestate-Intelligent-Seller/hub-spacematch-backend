import { Router } from "express";
import { requireAuth, requirePermission } from "../../middlewares/auth.js";
import * as c from "./listing.controller.js";

// ---------- Agent side: /api/v1/listings (signed in) ----------
export const listingRoutes = Router();
listingRoutes.use(requireAuth);

// Fixed paths first, so they aren't read as a listing id.
listingRoutes.get("/", c.list); //                                         GET    /listings?scope=mine|all|team
listingRoutes.post("/", c.create); //                                      POST   /listings
listingRoutes.get("/pick", c.pick); //                                     GET    /listings/pick
listingRoutes.get("/agents", requirePermission("listings.manage"), c.agents); //    GET    /listings/agents
listingRoutes.get("/team-choices", c.teamChoices); //                      GET    /listings/team-choices (who can co-list)
listingRoutes.get("/showing-inbox", requirePermission("listings.manage"), c.inbox); //                     GET  /listings/showing-inbox
listingRoutes.post("/showing-inbox/:inboxId/assign", requirePermission("listings.manage"), c.assignInbox); // POST /listings/showing-inbox/:inboxId/assign
listingRoutes.post("/zillow/forwarding-code", c.zillowForwardingCode); //  POST   /listings/zillow/forwarding-code
listingRoutes.patch("/events/:eventId", c.setEventStatus); //              PATCH  /listings/events/:eventId
listingRoutes.delete("/events/:eventId", c.removeEvent); //                DELETE /listings/events/:eventId
listingRoutes.patch("/suggestions/:suggestionId", c.updateSuggestion); //  PATCH  /listings/suggestions/:suggestionId

listingRoutes.get("/:id/deck", c.deck);
listingRoutes.get("/:id", c.get); //                                       GET    /listings/:id
listingRoutes.patch("/:id", c.update); //                                  PATCH  /listings/:id
listingRoutes.put("/:id/team", c.setTeam); //                             PUT    /listings/:id/team
listingRoutes.delete("/:id", c.remove); //                                 DELETE /listings/:id
listingRoutes.post("/:id/rotate-link", c.rotateLink); //                   POST   /listings/:id/rotate-link
listingRoutes.post("/:id/link-lofty", c.linkLofty); //                     POST   /listings/:id/link-lofty
listingRoutes.get("/:id/zillow-reports", c.zillowReports); //               GET    /listings/:id/zillow-reports
listingRoutes.post("/:id/zillow-paste", c.zillowPaste); //                 POST   /listings/:id/zillow-paste
listingRoutes.post("/:id/zillow-check", c.checkZillow); //                 POST   /listings/:id/zillow-check
listingRoutes.post("/:id/zillow-connect", c.connectZillow); //             POST   /listings/:id/zillow-connect
listingRoutes.patch("/:id/steps/:key", c.toggleStep); //                   PATCH  /listings/:id/steps/:key
listingRoutes.put("/:id/metrics/:weekOf", c.saveMetrics); //               PUT    /listings/:id/metrics/:weekOf
listingRoutes.post("/:id/events", c.addEvent); //                          POST   /listings/:id/events
listingRoutes.post("/:id/events/showingtime", c.addParsedShowing); //      POST   /listings/:id/events/showingtime
listingRoutes.get("/:id/suggestions", c.suggestions); //                   GET    /listings/:id/suggestions
listingRoutes.post("/:id/suggestions", c.addSuggestion); //                POST   /listings/:id/suggestions
listingRoutes.post("/:id/suggestions/refresh", c.refreshSuggestions); //   POST   /listings/:id/suggestions/refresh

// ---------- Seller side: /api/v1/portal (public, the token is the key) ----------
export const portalRoutes = Router();
portalRoutes.get("/:token", c.portal); //                   GET  /portal/:token
portalRoutes.post("/:token/seen", c.portalSeen); //         POST /portal/:token/seen
portalRoutes.post("/:token/approve-plan", c.portalApprove); // POST /portal/:token/approve-plan
