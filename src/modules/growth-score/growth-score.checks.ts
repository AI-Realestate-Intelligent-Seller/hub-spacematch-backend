// What the Growth Score check reads (ported from convex/growthScore.ts). No API keys except Lofty:
//  - Instagram: the public profile embed page (last posts + dates).
//  - YouTube: the public channel page + RSS feed (no API quota).
//  - Profile links: fetched to catch dead links.
//  - Lofty (READ-ONLY): the agent's leads in the last 30 days and whether they were touched;
//    overdue follow-ups + quiet clients come from the stored Home "Today".
// Google Business Profile reviews are not read yet (needs the Google API approval): see the service.
import type { ProfileKey, Signals } from "./growth-score.defs.js";

const DAY = 864e5;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

type Fetch = typeof fetch;

function timed(f: Fetch, url: string, init: RequestInit = {}, ms = 12_000) {
  return f(url, { ...init, signal: AbortSignal.timeout(ms), redirect: "follow" });
}

/** Instagram via the public profile embed (Instagram's JSON endpoints answer 401 from server IPs). Throws on outages. */
export async function checkInstagram(handle: string, now = Date.now(), f: Fetch = fetch): Promise<Signals["instagram"]> {
  if (!handle) return { ok: false, reason: "no_handle" };
  const res = await timed(f, `https://www.instagram.com/${encodeURIComponent(handle)}/embed/`, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (res.status === 404) return { ok: false, reason: "not_found" };
  if (!res.ok) throw new Error(`Instagram ${res.status}`);
  let t = await res.text();
  for (let i = 0; i < 4 && t.includes('\\"'); i++) t = t.replace(/\\\\/g, "\\").replace(/\\"/g, '"');
  const user = t.match(/"context":\{"username":"([^"]+)"/)?.[1];
  if (!user) return { ok: false, reason: "not_found" }; // a missing account's embed has no profile context
  if (/"is_private":true/.test(t)) return { ok: false, reason: "private" };
  const postsCount = Number(t.match(/"posts_count":(\d+)/)?.[1] ?? NaN);
  const nodes = t
    .split('"shortcode_media":')
    .slice(1)
    .map(c => ({
      at: Number(c.match(/"taken_at_timestamp":(\d{10})/)?.[1] ?? 0) * 1000,
      video: c.match(/"is_video":(true|false)/)?.[1] === "true" || /^\{"__typename":"GraphVideo"/.test(c),
    }))
    .filter(n => n.at > 0);
  const times = nodes.map(n => n.at).sort((a, b) => b - a);
  const cut = now - 28 * DAY;
  let posts28 = times.filter(x => x >= cut).length;
  let videos28 = nodes.filter(n => n.at >= cut && n.video).length;
  // Only the newest few posts are visible: if all fall inside 28 days, extrapolate the pace.
  const oldest = times[times.length - 1];
  if (times.length >= 4 && oldest !== undefined && oldest >= cut) {
    const factor = Math.min((28 * DAY) / Math.max(now - oldest, DAY), 8);
    posts28 = Math.round(times.length * factor);
    videos28 = Math.round(videos28 * factor);
  }
  return { ok: true, username: user, postsCount: Number.isFinite(postsCount) ? postsCount : null, posts28, videos28, lastPostAt: times[0] ?? null };
}

/** YouTube channel via its public page + RSS. Throws on outages. */
export async function checkYouTube(handle: string, now = Date.now(), f: Fetch = fetch): Promise<Signals["youtube"]> {
  if (!handle) return { ok: false, reason: "no_handle" };
  let channelId = handle.startsWith("UC") ? handle : handle.match(/channel\/(UC[\w-]{22})/)?.[1];
  if (!channelId) {
    const res = await timed(f, `https://www.youtube.com/${handle.startsWith("@") ? handle : `@${handle}`}`, { headers: { "User-Agent": UA, "Accept-Language": "en-US" } });
    if (res.status === 404) return { ok: false, reason: "not_found" };
    if (!res.ok) throw new Error(`YouTube ${res.status}`);
    const html = await res.text();
    channelId = html.match(/"externalId":"(UC[\w-]{22})"/)?.[1] ?? html.match(/channel\/(UC[\w-]{22})/)?.[1];
    if (!channelId) return { ok: false, reason: "not_found" };
  }
  const feed = await timed(f, `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`);
  if (feed.status === 404) return { ok: false, reason: "not_found" };
  if (!feed.ok) throw new Error(`YouTube feed ${feed.status}`);
  const times = (await feed.text())
    .split("<entry>")
    .slice(1)
    .map(e => Date.parse(e.match(/<published>([^<]+)/)?.[1] ?? ""))
    .filter(Number.isFinite)
    .sort((a, b) => b - a);
  return { ok: true, channelId, uploads28: times.filter(t => t >= now - 28 * DAY).length, lastUploadAt: times[0] ?? null };
}

/** Each entered profile link: live, broken (404/410) or entered (the site blocks bots / didn't answer). */
export async function checkLinks(links: Partial<Record<ProfileKey, string>>, f: Fetch = fetch): Promise<Signals["links"]> {
  const out: Signals["links"] = {};
  await Promise.all(
    Object.entries(links).map(async ([k, url]) => {
      if (!url) return;
      try {
        const res = await timed(f, url, { headers: { "User-Agent": UA } }, 10_000);
        out[k as ProfileKey] = res.status === 404 || res.status === 410 ? "broken" : res.ok ? "live" : "entered";
      } catch {
        out[k as ProfileKey] = "entered";
      }
    }),
  );
  return out;
}

type Get = <T>(path: string) => Promise<T>;
type LoftyLead = { stage?: string; source?: string; assignTime?: string; createTime?: string; lastTouch?: string };
export type TodayCounts = { followUps?: { overdue?: boolean }[]; olderOverdue?: number; quietCount?: number } | null;

/** Lofty, read-only: leads assigned in the last 30 days (each gets 24 h first) and how many were touched. */
export async function checkLofty(get: Get, userId: number, today: TodayCounts, now = Date.now()): Promise<NonNullable<Signals["lofty"]>> {
  const body = await get<{ leads?: LoftyLead[] }>(`/v1.0/leads?assignedUserId=${userId}&limit=100`);
  const t = (s?: string | null) => (s ? Date.parse(s.replace(/GMT$/, "Z")) : NaN);
  const recent = (body?.leads ?? []).filter(l => l.stage !== "Deleted" && !/csv|import/i.test(l.source ?? ""));
  const fresh = recent.filter(l => {
    const at = t(l.assignTime) || t(l.createTime);
    return at >= now - 30 * DAY && at <= now - DAY;
  });
  const touched = fresh.filter(l => t(l.lastTouch) > (t(l.assignTime) || t(l.createTime)));
  const overdue = (today?.followUps ?? []).filter(x => x.overdue).length + (today?.olderOverdue ?? 0);
  return { leads30: fresh.length, touched30: touched.length, overdue, quiet: today?.quietCount ?? 0 };
}
