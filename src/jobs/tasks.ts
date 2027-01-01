// Scheduled tasks (Vercel Cron calls GET /api/v1/cron/<task>; see vercel.json for the times).
import { cleanupChatUploads } from "../modules/assistant/assistant.cleanup.js";
import { recoverStale, runWeeklyRefresh } from "../modules/cma-builder/cma-builder.jobs.js";
import { dispatchQueued, syncMoved } from "../modules/cma/cma.dispatch.js";
import { config } from "../config/index.js";
import { runDueJobs } from "../modules/jobs/job.service.js";
import { dailySync } from "../modules/listing-social/listing-social.service.js";
import { runMondayReminders, runSellerWeekly, runTuesdayNudge } from "../modules/listings/listing.service.js";
import { syncUnlinkedListings } from "../modules/listings/listing.lofty.js";
import { refreshYoutube } from "../modules/listings/listing.youtube.js";
import { queueZillowChecks } from "../modules/listings/listing.zillow.js";
import { scanHomesEmails } from "../modules/listings/listing.homes-mail.js";
import { scanZillowReports } from "../modules/listings/listing.zillow-mail.js";
import { scanShowingTime } from "../modules/listings/listing.showingtime-mail.js";
import { mondayEmail } from "../modules/team/adoption.service.js";
import { refreshAll as refreshLoftyToday } from "../modules/today/today.service.js";
import { afternoon as followUpsAfternoon, morning as followUpsMorning } from "../modules/today/today.reminders.js";
import { refreshAll as refreshDailyClients } from "../modules/daily-clients/daily-client.service.js";
import { pull as pullHotSheet } from "../modules/hot-sheets/hot-sheet.service.js";
import { sync as syncNewLeads } from "../modules/new-leads/new-leads.service.js";
import { checkAll as checkGrowthScores, monthlyEmail as growthMonthlyEmail } from "../modules/growth-score/growth-score.service.js";
import { weeklyMail as growthPlanMonday } from "../modules/learning/learning.growth.js";
import { syncAll as syncDotloop } from "../modules/dotloop/dotloop.service.js";
import { syncAll as syncCalendars } from "../modules/calendar/calendar.service.js";
import { scanDeskIntake } from "../modules/desk/desk.intake.js";
import { cleanupReelUploads } from "../modules/reel-studio/reel-cleanup.js";
import { refreshAllWeb, refreshPaidAds } from "../modules/listing-ads/listing-ad.feeds.js";
import { syncOpenTasks } from "../modules/coding/coding.service.js";
import { syncSlackThreads } from "../modules/slack/slack.flow.js";
import { run as runMorningReport } from "../modules/morning-report/morning-report.service.js";
import { refreshAll as refreshRentalAvailability } from "../modules/rental-inventory/rental-inventory.service.js";
import { dailyTicks as launchStepTicks } from "../modules/launch-desk/launch-desk.service.js";
import { jobHandlers } from "./handlers.js";

export const TASKS: Record<string, () => Promise<unknown>> = {
  /** Every 10 minutes: queued follow-up work. */
  "run-jobs": () => runDueJobs(jobHandlers),
  /** Daily ~10am Chicago (after the Reels service's 7am read): copy social video views, then match
   *  and read YouTube Shorts from the brokerage channel (a YouTube failure doesn't undo the Reels sync). */
  "social-daily": async () => {
    const reels = await dailySync();
    const youtube = await refreshYoutube().catch(e => ({ error: String(e) }));
    return { reels, youtube };
  },
  /** Monday ~9am Chicago: agents' "this week's numbers" reminder. */
  "monday-reminders": () => runMondayReminders(),
  /** Monday ~8:30am Chicago: last week's Hub adoption summary to Michael. */
  "adoption-monday": () => mondayEmail(),
  /** Tuesday ~10am Chicago: ops get listings still missing numbers. */
  "tuesday-nudge": () => runTuesdayNudge(),
  /** Monday ~5pm Chicago: weekly report to sellers who switched it on. */
  "seller-weekly": () => runSellerWeekly(),
  /** Sunday ~9pm Chicago: new draft CMA versions for live listings (agents review; never auto-published). */
  "cma-weekly-refresh": () => runWeeklyRefresh(),
  /** Daily (vercel.json, ~5:30am Chicago): look up sellers of listings not yet linked to a Lofty lead (read-only). */
  "lofty-sync-unlinked": () => syncUnlinkedListings(),
  /** ~6am, 11am, 4pm Chicago (vercel.json): rebuild every agent's Home "Today" from Lofty (read-only). */
  "lofty-today": () => refreshLoftyToday(),
  /** Every 15 min, 6am to noon Chicago: each agent's Lofty buyers and today's 3 past clients (read-only). Agents already
   *  done today are skipped, so the later runs only retry the ones that failed. */
  "daily-clients": () => refreshDailyClients(),
  /** Every 30 min, 6am to noon Chicago: yesterday's MLS changes, once a day. Skipped until MLS Grid is connected. */
  "hot-sheet": () => pullHotSheet(),
  /** Daily ~6:15am Chicago: Day-7, Day-14 and Open house launch steps check themselves off by date. */
  "launch-steps": () => launchStepTicks(),
  /** ~8am Chicago, after the 6am Today refresh: each agent's follow-ups due/overdue + team summary (FOLLOWUP_REMINDERS). */
  "followups-morning": () => followUpsMorning(),
  /** ~5pm Chicago, after the 4pm refresh: follow-ups due today still open in Lofty (FOLLOWUP_REMINDERS). */
  "followups-afternoon": () => followUpsAfternoon(),
  /** Every 4 hours (vercel.json): copy each connected agent's dotloop loops (read-only). */
  "dotloop-sync": () => syncDotloop(),
  /** Every 15 minutes (vercel.json): copy Hub appointments and open houses into connected Google Calendars. */
  "calendar-sync": () => syncCalendars(),
  /** Every 5 minutes: New Leads tracker reads new Lofty leads + texts/calls (read-only); reply alerts if NEW_LEADS_ALERTS=on. */
  "new-leads-sync": () => syncNewLeads(),
  /** Mondays ~6am + 6:30am Chicago: re-check every agent's Growth Score (the second run finishes what the first couldn't). */
  "growth-check": () => checkGrowthScores(),
  /** Mondays ~9am Chicago: on the first Monday only, ranking to Michael + each agent's card (only if GROWTH_EMAILS=on). */
  "growth-email": () => growthMonthlyEmail(),
  /** Mondays ~9:15am Chicago: each agent in their first 90 days gets this week's plan tasks (only if GROWTH_PLAN_EMAILS=on). */
  "growth-plan-monday": () => growthPlanMonday(),
  /** Hourly: CMA collections stuck by a crashed worker go back to the queue (or fail after 3 tries). */
  "cma-recover": () => recoverStale(),
  /** Every 30 minutes: older CMA requests follow their CMA Builder report, then a few of the oldest "Queued"
   *  ones move to the CMA Builder (CMA_REQUEST_DISPATCH per run, so a backlog and its Firecrawl spend are spread out). */
  "cma-requests": async () => {
    const synced = await syncMoved();
    const n = config.cmaRequestDispatch;
    const dispatched = n > 0 ? await dispatchQueued(n) : { moved: 0, needsInfo: 0 };
    return { synced, moved: dispatched.moved, needsInfo: dispatched.needsInfo };
  },
  /** Twice daily (~8:30am + 1:30pm Chicago): read forwarded Zillow "Daily Listing Report" emails into listings' numbers. */
  "zillow-reports": () => scanZillowReports(),
  /** Twice daily (~8:35am + 1:35pm Chicago): Homes.com's listing emails → link, Live/Popular/Hot tags, seller update. */
  "homes-emails": () => scanHomesEmails(),
  /** Every 2 hours: file forwarded ShowingTime emails (showings, cancellations, feedback) on their listings. */
  "showingtime-scan": () => scanShowingTime(),
  /** Every 10 minutes: Peak Presence lead / appointment emails in the reports mailbox → Lead Desk "To vet". */
  "desk-intake": () => scanDeskIntake(),
  /** Daily ~4am Chicago: phone uploads no order uses, older than 30 days (and unfinished uploads), are deleted. */
  "reel-uploads-cleanup": async () => {
    const [reels, chat] = await Promise.allSettled([cleanupReelUploads(), cleanupChatUploads()]); // one failing doesn't stop the other
    for (const r of [reels, chat]) if (r.status === "rejected") throw r.reason;
    return { reels: reels.status === "fulfilled" ? reels.value : null, chat: chat.status === "fulfilled" ? chat.value : null };
  },
  /** ~7am + 5pm Chicago: Google Analytics numbers on live listings' website cards (skipped until GA is connected). */
  "listing-web": () => refreshAllWeb(),
  /** ~8:20am + 5:20pm Chicago: Meta Ads + Google Ads campaigns onto listings' ad cards (skipped until connected). */
  "paid-ads": () => refreshPaidAds(),
  /** Mon + Thu ~8am Chicago (vercel.json): read each live listing's Zillow page through Firecrawl (views, saves,
   *  status, price, details) in the worker. Skipped while FIRECRAWL_API_KEY is unset (Zillow blocks the plain browser). */
  "zillow-pages": () => queueZillowChecks(),
  /** Every 5 minutes: Coding desk tasks move on (and notify) even when nobody has the page open, and plans asked
   *  for in Slack are posted there when ready. */
  /** ~7:30am Chicago (vercel.json): build today's Morning report (Home + /morning-reports) and DM eligible Hub members in Slack. */
  "morning-report": () => runMorningReport(),
  /** Hourly (vercel.json): read connected buildings' advertised units through Firecrawl (Rental availability). */
  "rental-availability": () => refreshRentalAvailability(),
  "coding-sync": async () => ({ tasks: await syncOpenTasks(), slack: await syncSlackThreads() }),
};
