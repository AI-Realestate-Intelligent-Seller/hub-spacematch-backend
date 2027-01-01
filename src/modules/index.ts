import { deskRoutes, publicDeskRoutes } from "./desk/desk.routes.js";
import { handDeliverRoutes } from "./mailers/hand-deliver.routes.js";
import { mailersRoutes } from "./mailers/mailer.routes.js";
// The one place where feature modules are mounted.
// Adding a module = one import + one line below.
// (Better Auth's /api/v1/auth/* handler is mounted in app.ts, before the JSON body parser.)
import { Router } from "express";
import { adOrderRoutes } from "./ad-orders/ad-order.routes.js";
import { announcementRoutes } from "./announcements/announcement.routes.js";
import { cmaRoutes, cmaWorkerRoutes } from "./cma/cma.routes.js";
import { docShareRoutes, publicDocShareRoutes } from "./doc-shares/doc-share.routes.js";
import { cmaListingRoutes, cmaReportLinkRoutes, cmaReportRoutes, cmaSellerRoutes } from "./cma-builder/cma-builder.routes.js";
import { cronRoutes } from "./cron/cron.routes.js";
import { commissionBuildingRoutes } from "./commission-buildings/commission-building.routes.js";
import { rentalInventoryRoutes } from "./rental-inventory/rental-inventory.routes.js";
import { emailTemplateRoutes } from "./email-templates/email-template.routes.js";
import { feedbackRoutes } from "./feedback/feedback.routes.js";
import { formRoutes } from "./forms/form.routes.js";
import { googleMailRoutes } from "./google-mail/google-mail.routes.js";
import { healthRoutes } from "./health/health.routes.js";
import { helpRoutes } from "./help/help.routes.js";
import { listingAdRoutes } from "./listing-ads/listing-ad.routes.js";
import { listingPlanRoutes } from "./listing-plans/listing-plan.routes.js";
import { launchDeskRoutes, listingLaunchRoutes, publicListingPhotoRoutes } from "./launch-desk/launch-desk.routes.js";
import { listingSocialRoutes } from "./listing-social/listing-social.routes.js";
import { listingRoutes, portalRoutes } from "./listings/listing.routes.js";
import { marketMeRoutes, publicReviewRoutes } from "./market-me/market-me.routes.js";
import { openHouseRoutes } from "./open-houses/open-house.routes.js";
import { reelStudioRoutes } from "./reel-studio/reel.routes.js";
import { publicLoginDomainRoutes, settingRoutes } from "./settings/setting.routes.js";
import { sellerListRoutes } from "./seller-lists/seller-list.routes.js";
import { mailerPublicRoutes } from "./mailers/mailer.public.js";
import { driveRoutes } from "./drive/drive.routes.js";
import { pastClientRoutes } from "./past-clients/past-client.routes.js";
import { toolSetupRoutes } from "./tool-setup/tool-setup.routes.js";
import { inviteLinkRoutes, publicRosterRoutes, userRoutes, viewAsRoutes } from "./users/user.routes.js";
import { publicVendorRoutes, vendorRoutes } from "./vendors/vendor.routes.js";
import { voiceFillRoutes } from "./voice-fill/voice-fill.routes.js";
import { publicWhyRoutes, whyRoutes } from "./why/why.routes.js";
import { learningRoutes } from "./learning/learning.routes.js";
import { teamRoutes } from "./team/team.routes.js";
import { todayRoutes } from "./today/today.routes.js";
import { morningReportRoutes } from "./morning-report/morning-report.routes.js";
import { brokerRoutes } from "./broker/broker.routes.js";
import { dailyClientRoutes } from "./daily-clients/daily-client.routes.js";
import { hotSheetRoutes } from "./hot-sheets/hot-sheet.routes.js";
import { newLeadsRoutes } from "./new-leads/new-leads.routes.js";
import { growthScoreRoutes } from "./growth-score/growth-score.routes.js";
import { fubRoutes } from "./fub/fub.routes.js";
import { lobConnectionRoutes } from "./lob-connections/lob-connection.routes.js";
import { dotloopRoutes } from "./dotloop/dotloop.routes.js";
import { canvaRoutes } from "./canva/canva.routes.js";
import { zenlistRoutes } from "./zenlist/zenlist.routes.js";
import { giraffe360Routes } from "./giraffe360/giraffe360.routes.js";
import { githubRoutes } from "./github/github.routes.js";
import { calendarRoutes } from "./calendar/calendar.routes.js";
import { connectLinkRoutes } from "./connect-links/connect-link.routes.js";
import { slackConnectRoutes } from "./slack/slack-connect.routes.js";
import { cardPaymentRoutes } from "./card-payments/card-payment.routes.js";
import { notificationRoutes } from "./notifications/notification.routes.js";
import { assistantRoutes } from "./assistant/assistant.routes.js";
import { kohdaConnectRoutes } from "./kohda-connect/kohda-connect.routes.js";
import { adminDbRoutes } from "./admin-db/admin-db.routes.js";
import { publicPreviewRoutes } from "./coding/coding.drawn.js";
import { codingRoutes } from "./coding/coding.routes.js";
import { documentRoutes } from "./documents/document.routes.js";
import { mredRoutes } from "./mred/mred.routes.js";

export function moduleRoutes(): Router {
  const router = Router();

  router.use("/health", healthRoutes);
  router.use("/forms", formRoutes);
  router.use("/documents", documentRoutes); // PDFs made for the person (Kohda)
  router.use("/google-mail", googleMailRoutes);
  router.use("/cron", cronRoutes);
  router.use("/users", userRoutes);
  router.use("/view-as", viewAsRoutes); // a "View as" tab closing ends its token (no sign-in; the token itself)
  router.use("/invites", inviteLinkRoutes); // /join/<token>: choose a password (no sign-in)
  router.use("/settings", settingRoutes);
  router.use("/public/login-domains", publicLoginDomainRoutes); // sign-up / invite forms check the email domain
  router.use("/desk", deskRoutes);
  router.use("/public/appointments", publicDeskRoutes);
  router.use("/listings", cmaListingRoutes); // /listings/:id/cma/* (before the other /listings routers)
  router.use("/listings", listingAdRoutes);
  router.use("/listings", listingPlanRoutes);
  router.use("/listings", listingSocialRoutes);
  router.use("/listings", handDeliverRoutes); // /listings/:id/hand-deliver (free cards for the nearest homes)
  router.use("/listings", listingLaunchRoutes); // /listings/:id/launch/* (media, facts, copy, MLS + TAN)
  router.use("/listings", listingRoutes);
  router.use("/launch-desk", launchDeskRoutes); // office: every open listing and what it still needs
  router.use("/public/listing-photos", publicListingPhotoRoutes); // cover photos uploaded to the Hub (no sign-in)
  router.use("/portal", cmaSellerRoutes); // /portal/:token/cma*
  router.use("/portal", portalRoutes);
  router.use("/vendors", vendorRoutes);
  router.use("/mailers", mailersRoutes);
  router.use("/public/mailers", mailerPublicRoutes); // QR landing /v/<code>: scan + reply (no sign-in)
  router.use("/public/docs", publicDocShareRoutes); // Send to client: /d/<token> decks and guides (no sign-in)
  router.use("/public/report", cmaReportLinkRoutes); // the seller's private CMA link /report/<token> (no sign-in)
  router.use("/public", publicVendorRoutes);
  router.use("/help-requests", helpRoutes);
  router.use("/email-templates", emailTemplateRoutes);
  router.use("/commission-buildings", commissionBuildingRoutes);
  router.use("/rental-inventory", rentalInventoryRoutes);
  router.use("/feedback", feedbackRoutes);
  router.use("/past-clients", pastClientRoutes);
  router.use("/open-houses", openHouseRoutes);
  router.use("/market-me", marketMeRoutes);
  router.use("/public/reviews", publicReviewRoutes);
  router.use("/public/roster", publicRosterRoutes);
  router.use("/announcements", announcementRoutes);
  router.use("/ad-orders", adOrderRoutes);
  router.use("/reel-studio", reelStudioRoutes);
  router.use("/seller-lists", sellerListRoutes);
  router.use("/drive", driveRoutes); // Agent Videos on Google Drive
  router.use("/cma", cmaRoutes);
  router.use("/cma-worker", cmaWorkerRoutes);
  router.use("/cma-reports", cmaReportRoutes);
  router.use("/doc-shares", docShareRoutes);
  router.use("/tool-setup", toolSetupRoutes);
  router.use("/voice-fill", voiceFillRoutes);
  router.use("/why", whyRoutes); // Why SpaceMatch link (agents)
  router.use("/public/why", publicWhyRoutes); // the prospect page /m/<slug>
  router.use("/learning", learningRoutes); // Academy + 90-day plan
  router.use("/team", teamRoutes); // Team roster, agent logins, adoption scoreboard
  router.use("/broker", brokerRoutes); // brokers: their agents, dashboard, listings
  router.use("/morning-reports", morningReportRoutes); // staff: daily Morning report
  router.use("/today", todayRoutes); // Home "Today" from Lofty (read-only)
  router.use("/daily-clients", dailyClientRoutes); // Past clients of the day (Lofty read-only)
  router.use("/hot-sheet", hotSheetRoutes); // yesterday's MLS changes in the agent's areas + buyer matches
  router.use("/mred", mredRoutes); // MRED MLS: an agent's closed sales and listing details (admins save the token in Settings)
  router.use("/new-leads", newLeadsRoutes); // New Leads tracker (Lofty read-only)
  router.use("/growth-score", growthScoreRoutes); // Growth Score cards + staff ranking
  router.use("/notifications", notificationRoutes); // phone / browser notifications (Web Push)
  router.use("/dotloop", dotloopRoutes); // the agent's own dotloop (read-only loops)
  router.use("/canva", canvaRoutes); // the agent's own Canva (Connect API, OAuth)
  router.use("/zenlist", zenlistRoutes); // the agent's own Zenlist (partner OAuth)
  router.use("/giraffe360", giraffe360Routes); // the agent's own Giraffe360 (partner OAuth)
  router.use("/github", githubRoutes); // admins: each admin's own GitHub connection (Settings › App connections)
  router.use("/calendar", calendarRoutes); // the person's own Google Calendar (copies Hub items in; Kohda reads/adds)
  router.use("/connect-links", connectLinkRoutes); // one-time links that start connecting an app (from Slack too)
  router.use("/slack-connect", slackConnectRoutes); // admins: "Add to Slack" workspaces
  router.use("/card-payments", cardPaymentRoutes); // Pay by card (Stripe Checkout); the webhook is in app.ts
  router.use("/lob-connection", lobConnectionRoutes); // the person's own Lob account (their postcards are billed there)
  router.use("/fub", fubRoutes); // the agent's own Follow Up Boss (copies Hub leads into it)
  router.use("/assistant", assistantRoutes); // Kohda, the Hub assistant (kohda/ service when KOHDA_URL is set)
  router.use("/kohda-connect", kohdaConnectRoutes); // standalone Kohda: connect, send skills, who gets its chat
  router.use("/public/previews", publicPreviewRoutes); // a coding task's preview, on its one-hour link
  router.use("/coding", codingRoutes); // Coding desk (admins): coding tasks for the AI, previews, approve → live
  router.use("/admin-db", adminDbRoutes); // admins: Kohda's database tool (kohda_admin login, ADMIN_DB_URL)

  return router;
}
