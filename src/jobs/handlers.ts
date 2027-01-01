import { notifyDesk } from "../modules/desk/desk.mail.js";
import { notifyCampaign } from "../modules/mailers/mail-order.mail.js";
// What each queued job kind does. Kinds not listed here (e.g. adOrders.createMetaDraft, a Meta Ads write;
// the listing plan build runs in the worker) wait in the jobs table until their connector is built;
// nothing is lost.
import { runCollect, runRenderPdf } from "../modules/cma-builder/cma-builder.jobs.js";
import { JOB_COLLECT, JOB_RENDER_PDF, JOB_ENRICH_COMPARABLES, runComparableEnrichment } from "../modules/cma-builder/cma-builder.service.js";
import { pushAnnouncement, pushToEmail } from "../modules/announcements/announcement.service.js";
import type { Category } from "../modules/notifications/notification.service.js";
import { escalateIfUnanswered, notifyFormReceived } from "../modules/forms/form.mail.js";
import { JOB_DOTLOOP_SYNC, syncByEmail as dotloopSync } from "../modules/dotloop/dotloop.service.js";
import { check as cardPayCheck, JOB_CARD_CHECK } from "../modules/card-payments/card-payment.service.js";
import { JOB_FUB_PUSH, pushLead as fubPushLead, queueLeadCopy as queueFubCopy } from "../modules/fub/fub.service.js";
import type { JobHandler } from "../modules/jobs/job.service.js";
import { retryReelsAction, syncListingJob } from "../modules/listing-social/listing-social.service.js";
import { notifyFeedbackToReview, sendPlanApprovedMail } from "../modules/listings/listing.service.js";
import { autoQueue as autoQueuePlan, JOB_PLAN_AUTO } from "../modules/listing-plans/listing-plan.service.js";
import { syncListingSeller } from "../modules/listings/listing.lofty.js";
import { JOB_READY_FOR_MLS, mailReadyForMls } from "../modules/launch-desk/launch-desk.service.js";
import { refreshYoutube } from "../modules/listings/listing.youtube.js";
import { JOB_ZILLOW_ROLLUP, rollupListing } from "../modules/listings/listing.zillow-mail.js";
import { JOB_MRED_SYNC, syncJob as mredSync } from "../modules/mred/mred.service.js";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export const jobHandlers: Record<string, JobHandler> = {
  "mail.campaign-notify": p => notifyCampaign(str(p.campaignId), str(p.reason)),
  "forms.received": async p => {
    // Copy to the agent's own Follow Up Boss first (its own job, sent once), then email the agent.
    await queueFubCopy(str(p.submissionId));
    await notifyFormReceived(str(p.submissionId));
  },
  "forms.escalate": p => escalateIfUnanswered(str(p.submissionId)),
  [JOB_FUB_PUSH]: p => fubPushLead(str(p.submissionId)),
  [JOB_DOTLOOP_SYNC]: p => dotloopSync(str(p.email)),
  [JOB_CARD_CHECK]: async p => void (await cardPayCheck(str(p.sessionId), true)),
  "desk.notice": p => notifyDesk(str(p.id), str(p.kind), str(p.token) || null),
  // Reels service calls that failed when the listing changed (retried here).
  "reels.archive": p => retryReelsAction("archive", str(p.propertyId)),
  "reels.unarchive": p => retryReelsAction("unarchive", str(p.propertyId)),
  "reels.remove": p => retryReelsAction("remove", str(p.propertyId)),
  // A listing's video links changed (or it was created): sync them to the Reels service and copy views.
  "reels.refresh": p => syncListingJob(str(p.listingId)),
  // Launch desk: photos are in and the copy is approved, so the office can enter the home in MLS.
  [JOB_READY_FOR_MLS]: p => mailReadyForMls(str(p.listingId)),
  // Emails queued by earlier code (now sent straight away; kept for jobs already in the table).
  "listingMail.planApproved": p => sendPlanApprovedMail(str(p.listingId), Array.isArray(p.titles) ? p.titles.map(String) : []),
  "listingMail.feedbackToReview": p => notifyFeedbackToReview(str(p.listingId)),
  // CMA Builder collection with providers that don't need a browser (RentCast). Browser collection
  // ("cmaBuilder.collectBrowser") runs only in the worker.
  [JOB_COLLECT]: runCollect,
  [JOB_ENRICH_COMPARABLES]: runComparableEnrichment,
  // CMA PDF/PowerPoint: normally rendered in the request; this retries one that failed there.
  [JOB_RENDER_PDF]: runRenderPdf,

  // Web Push to phones/browsers that turned notifications on (skipped while VAPID keys are unset).
  "push.announce": async p => void (await pushAnnouncement(str(p.announcementId))),
  "push.toEmail": async p => void (await pushToEmail(str(p.email), { title: str(p.title), body: str(p.body), url: str(p.url) || "/" }, (str(p.category) || "team") as Category)),

  // Find the listing's seller among the Lofty leads (read-only; never writes to Lofty).
  // New listing: queue its Neighborhood & marketing plan (the build itself runs in the worker).
  [JOB_PLAN_AUTO]: p => autoQueuePlan(str(p.listingId), str(p.email)),
  "lofty.syncListingSeller": async p => void (await syncListingSeller(str(p.listingId), p.force === true)),

  // The listing's YouTube Short: auto-match by street name and read views (skipped without a key).
  "youtube.refresh": async p => void (await refreshYoutube(str(p.listingId) || undefined)),

  // A listing was created or its address/live date changed: add up any Zillow report emails already saved for it.
  [JOB_ZILLOW_ROLLUP]: async p => void (await rollupListing(str(p.listingId))),

  // MRED closed sales copied from MLS Grid (read-only): a chunk per run; the job queues its own next run.
  [JOB_MRED_SYNC]: () => mredSync(),
};
