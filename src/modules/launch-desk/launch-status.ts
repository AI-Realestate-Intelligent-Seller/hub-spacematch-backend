// Launch status (was convex/launchStatus.ts): one listing's launch as a timeline. What's done, what's happening now,
// what's next and when. Built only from what the Hub already records. No database or network here, so it's easy to test.
import type { ListingRow } from "../listings/listing.model.js";

export type StepState = "done" | "now" | "next" | "problem" | "skip";
export type StatusStep = {
  key: string;
  group: string;
  title: string;
  state: StepState;
  /** When it happened (ISO time). */
  at?: string;
  /** The day it is planned for, or happened on, when there is no time (YYYY-MM-DD). */
  day?: string;
  when: string;
  detail: string;
  links?: { label: string; url: string }[];
};

export type StatusInput = {
  listing: Pick<ListingRow, "status" | "steps" | "copy" | "facts" | "mlsNumber" | "mlsStatus" | "tanAt" | "tanBy" | "liveDate" | "links">;
  photos: number;
  videos: number;
  ads: { channel: string; status: string; startDate: string | null }[];
  orders: { status: string; tier: string; createdAt: Date }[]; // newest first
  openHouses: { date: string; start: string; end: string; hostName: string | null }[]; // oldest first
  signins: number;
  today: string;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const clock = (t: string) => {
  const [h = 0, m = 0] = t.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};
const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const CHANNEL: Record<string, string> = { meta: "Instagram and Facebook", google: "Google", lofty: "Lofty" };

export function launchTimeline(i: StatusInput): StatusStep[] {
  const { listing: l, today } = i;
  const ticked = (key: string) => l.steps.find(s => s.key === key && s.done);
  /** When a checklist step was checked off. */
  const at = (key: string) => {
    const t = ticked(key)?.doneAt;
    return t ? { at: t } : {};
  };
  const prelaunch = l.status === "Preparing" || l.status === "Coming soon";
  const live = !prelaunch || !!ticked("mls");
  const approved = !!l.copy.approvedAt;
  const steps: StatusStep[] = [];

  // ---------- The agent ----------
  const mediaDone = i.photos > 0 || !!ticked("media");
  steps.push({
    key: "media", group: "You", title: "Photos and videos", state: mediaDone ? "done" : "now", ...(mediaDone ? at("media") : {}),
    when: mediaDone ? "" : "Waiting on you",
    detail: i.photos || i.videos ? `${plural(i.photos, "photo")} and ${plural(i.videos, "video")} uploaded` : mediaDone ? "Checked off by hand" : "Upload them in Launch tools.",
  });
  const copyDone = approved || !!ticked("copy");
  const facts = Object.keys(l.facts).length;
  steps.push({
    key: "copy", group: "You", title: "Property facts and listing copy", state: copyDone ? "done" : "now", ...(approved ? { at: l.copy.approvedAt! } : at("copy")),
    when: copyDone ? "" : l.copy.remarks ? "Waiting on you to approve the copy" : "Waiting on you",
    detail: [facts ? `${plural(facts, "fact")} filled in` : "", approved ? `copy approved${l.copy.approvedBy ? ` by ${l.copy.approvedBy}` : ""}` : l.copy.remarks ? "copy written, not approved" : copyDone ? "checked off by hand" : "copy not written yet"].filter(Boolean).join(" · "),
  });

  // ---------- The office ----------
  const officeReady = mediaDone && copyDone;
  steps.push({
    key: "mls", group: "Office", title: "MLS entry", state: l.mlsNumber || ticked("mls") ? "done" : live ? "problem" : officeReady ? "now" : "next",
    when: l.mlsNumber || ticked("mls") ? "" : live ? "The MLS # is missing" : officeReady ? "The office has the MLS sheet" : "After the photos and the approved copy are in",
    detail: l.mlsNumber ? `MLS #${l.mlsNumber}${l.mlsStatus ? ` · ${l.mlsStatus}` : ""}` : ticked("mls") ? "Checked off by hand. The MLS # isn't saved in the Hub." : "They enter it from the MLS sheet and type the MLS # into the Hub.",
  });
  const tanDone = !!l.tanAt || !!ticked("broadcast");
  steps.push({
    key: "tan", group: "Office", title: "Top Agent Network post", ...(l.tanAt ? { at: l.tanAt.toISOString() } : at("broadcast")),
    state: tanDone ? "done" : live ? "skip" : l.copy.tan || copyDone ? "now" : "next",
    when: tanDone ? "" : live ? "Not posted before it went live" : l.copy.tan || copyDone ? "The office can post it now" : "After the copy is written",
    detail: tanDone ? (l.tanBy ? `Added by ${l.tanBy}` : "Other top agents have seen it") : "Tells other top agents the home is coming soon.",
  });

  // ---------- Going live ----------
  const soon = !!ticked("comingSoon") || l.status === "Coming soon";
  steps.push({
    key: "comingSoon", group: "Going live", title: "Coming Soon", ...at("comingSoon"), state: soon ? "done" : live ? "skip" : "next",
    when: soon ? "" : live ? "Went straight to Active" : "Set the status to Coming soon when you start telling people",
    detail: "Buyers and partner agents hear about it early.",
  });
  const late = !live && !!l.liveDate && l.liveDate < today;
  steps.push({
    key: "live", group: "Going live", title: "Active on the MLS", state: live ? "done" : late ? "problem" : "next", ...(l.liveDate ? { day: l.liveDate } : {}),
    when: live ? "" : late ? "That date has passed. Set a new one, or mark it Active" : l.liveDate === today ? "Today" : l.liveDate ? "Planned" : "Add the date in the listing's Details",
    detail: live ? "Buyers can see it on Zillow, Realtor.com, Redfin and more." : "The office switches the MLS to Active on this day.",
  });

  // ---------- Marketing ----------
  const link = (key: string, title: string, url: string | undefined, label: string, todo: string): StatusStep => ({
    key, group: "Marketing", title, state: url || ticked(key) ? "done" : "next", ...at(key), when: url || ticked(key) ? "" : "Waiting on you",
    detail: url ? "" : ticked(key) ? "Checked off by hand" : todo, ...(url ? { links: [{ label, url }] } : {}),
  });
  steps.push(link("landing", "Property website", l.links.website, "Open the website", "Add its link in the listing's Details."));
  steps.push(link("reel", "Instagram Reel", l.links.reel, "Open the Reel", "Order a Reel, then add its link in the listing's Details."));
  steps.push({ group: "Marketing", title: "Ads", key: "ads", ...adStep(i, !!ticked("ads"), at("ads")) });

  // ---------- After ----------
  const upcoming = i.openHouses.find(o => o.date >= today);
  const held = i.openHouses.filter(o => o.date < today).at(-1);
  const ohDone = !!held || i.signins > 0 || !!ticked("openHouse");
  const guests = i.signins ? `${plural(i.signins, "guest")} signed in` : "";
  const next = upcoming ? `${clock(upcoming.start)} to ${clock(upcoming.end)}${upcoming.hostName ? ` · ${upcoming.hostName} is hosting` : " · needs a host"}` : "";
  if (ohDone) steps.push({ key: "openHouse", group: "After it's live", title: "Open house", state: "done", ...(held ? { day: held.date } : at("openHouse")), when: "", detail: [guests, upcoming ? `next one ${dayName(upcoming.date)}, ${next}` : ""].filter(Boolean).join(" · ") });
  else if (upcoming) steps.push({ key: "openHouse", group: "After it's live", title: "Open house", state: upcoming.hostName ? "next" : "problem", day: upcoming.date, when: next, detail: "It's on the Open house calendar." });
  else steps.push({ key: "openHouse", group: "After it's live", title: "Open house", state: "next", when: "Not scheduled", detail: "Add one in the Open house calendar." });
  for (const [key, title, days, detail] of [
    ["day7", "Day 7 report", 7, "Go over the first week's numbers with your seller."],
    ["day14", "Day 14 checkpoint", 14, "Check price and strategy against the competition and buyer feedback."],
  ] as const) {
    const day = l.liveDate ? addDays(l.liveDate, days) : undefined;
    const done = !!ticked(key);
    steps.push({ key, group: "After it's live", title, state: done ? "done" : live && day && day <= today ? "now" : "next", ...(day ? { day } : done ? at(key) : {}), when: done ? "" : day ? (live && day <= today ? "Time to do this" : `${days} days after going live`) : "Once the live date is set", detail });
  }
  return steps;
}

function adStep(i: StatusInput, ticked: boolean, at: { at?: string }): Pick<StatusStep, "state" | "at" | "day" | "when" | "detail"> {
  const campaigns = i.ads.filter(a => a.channel in CHANNEL);
  const names = (list: typeof campaigns) => list.map(a => CHANNEL[a.channel]).join(", ");
  const running = campaigns.filter(a => a.status === "running");
  const ran = campaigns.filter(a => a.status === "ended" || a.status === "paused");
  const scheduled = campaigns.find(a => a.status === "scheduled");
  const order = i.orders.find(o => o.status !== "cancelled");
  if (running.length) return { state: "done", ...at, when: "Running now", detail: names(running) };
  if (ticked || ran.length || order?.status === "live" || order?.status === "done") return { state: "done", ...at, when: "", detail: names(ran) };
  if (scheduled) return { state: "next", ...(scheduled.startDate ? { day: scheduled.startDate } : {}), when: "Scheduled", detail: names([scheduled]) };
  if (order?.status === "requested") return { state: "now", at: order.createdAt.toISOString(), when: "Ordered. Waiting for the office to approve it", detail: "" };
  if (order?.status === "approved") return { state: "now", when: "Approved. The office is setting it up", detail: "" };
  if (order?.status === "declined") return { state: "problem", when: "The office declined the ad order", detail: "See why in the listing's Ads & web tab." };
  return { state: "next", when: "Not ordered", detail: "Order ads in the listing's Ads & web tab." };
}
