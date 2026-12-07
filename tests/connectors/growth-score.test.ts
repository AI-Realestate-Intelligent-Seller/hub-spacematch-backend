// Growth Score checks against fake web pages and a fake Lofty (no API key, no network, no database).
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInstagram, checkLinks, checkLofty, checkYouTube } from "../../src/modules/growth-score/growth-score.checks.js";
import { score } from "../../src/modules/growth-score/growth-score.defs.js";

const NOW = Date.parse("2026-12-07T15:00:00Z");
const DAY = 864e5;
const sec = (ms: number) => Math.floor(ms / 1000);

const fakeFetch = (pages: Record<string, { status?: number; body?: string }>) =>
  (async (url: string | URL | Request) => {
    const u = String(url);
    const hit = Object.entries(pages).find(([k]) => u.startsWith(k))?.[1];
    if (!hit) throw new Error(`unexpected fetch ${u}`);
    return new Response(hit.body ?? "", { status: hit.status ?? 200 });
  }) as typeof fetch;

test("growth: Instagram embed → posts in the last 28 days", async () => {
  const post = (ms: number, video: boolean) => `"shortcode_media":{"is_video":${video},"taken_at_timestamp":${sec(ms)}}`;
  const body = `{"context":{"username":"jane.realty"},"posts_count":120,${post(NOW - 2 * DAY, true)},${post(NOW - 10 * DAY, false)},${post(NOW - 40 * DAY, false)}}`;
  const ig = await checkInstagram("jane.realty", NOW, fakeFetch({ "https://www.instagram.com/jane.realty/embed/": { body } }));
  assert.deepEqual(ig, { ok: true, username: "jane.realty", postsCount: 120, posts28: 2, videos28: 1, lastPostAt: sec(NOW - 2 * DAY) * 1000 });
  assert.deepEqual(await checkInstagram("", NOW), { ok: false, reason: "no_handle" });
  assert.deepEqual(await checkInstagram("x", NOW, fakeFetch({ "https://www.instagram.com/x/embed/": { body: "{}" } })), { ok: false, reason: "not_found" });
  const priv = `{"context":{"username":"p"},"is_private":true}`;
  assert.deepEqual(await checkInstagram("p", NOW, fakeFetch({ "https://www.instagram.com/p/embed/": { body: priv } })), { ok: false, reason: "private" });
  await assert.rejects(checkInstagram("down", NOW, fakeFetch({ "https://www.instagram.com/down/embed/": { status: 500 } })));
});

test("growth: YouTube handle → channel → uploads in 28 days", async () => {
  const id = "UC1234567890123456789012";
  const xml = `<feed><entry><published>${new Date(NOW - 3 * DAY).toISOString()}</published></entry><entry><published>${new Date(NOW - 60 * DAY).toISOString()}</published></entry></feed>`;
  const yt = await checkYouTube("@janesells", NOW, fakeFetch({ "https://www.youtube.com/@janesells": { body: `"externalId":"${id}"` }, "https://www.youtube.com/feeds/videos.xml": { body: xml } }));
  assert.deepEqual(yt, { ok: true, channelId: id, uploads28: 1, lastUploadAt: NOW - 3 * DAY });
  assert.deepEqual(await checkYouTube("@gone", NOW, fakeFetch({ "https://www.youtube.com/@gone": { status: 404 } })), { ok: false, reason: "not_found" });
});

test("growth: profile links live / broken / entered", async () => {
  const links = await checkLinks(
    { zillow: "https://zillow.com/a", realtor: "https://realtor.com/b", facebook: "https://facebook.com/c" },
    fakeFetch({ "https://zillow.com/a": {}, "https://realtor.com/b": { status: 404 }, "https://facebook.com/c": { status: 403 } }),
  );
  assert.deepEqual(links, { zillow: "live", realtor: "broken", facebook: "entered" });
});

test("growth: Lofty leads touched in 30 days, read-only", async () => {
  const calls: string[] = [];
  const v1 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "GMT");
  const get = async <T>(path: string): Promise<T> => {
    calls.push(path);
    return {
      leads: [
        { assignTime: v1(NOW - 5 * DAY), lastTouch: v1(NOW - 4 * DAY) }, // touched
        { assignTime: v1(NOW - 6 * DAY) }, // never touched
        { assignTime: v1(NOW - 2 * 3600e3) }, // under 24 h: not counted yet
        { assignTime: v1(NOW - 40 * DAY) }, // too old
        { assignTime: v1(NOW - 3 * DAY), source: "CSV Import" }, // imports don't count
      ],
    } as T;
  };
  const r = await checkLofty(get, 42, { followUps: [{ overdue: true }, { overdue: false }], olderOverdue: 2, quietCount: 3 }, NOW);
  assert.deepEqual(r, { leads30: 2, touched30: 1, overdue: 3, quiet: 3 });
  assert.deepEqual(calls, ["/v1.0/leads?assignedUserId=42&limit=100"]);
});

test("growth: score works with Google not connected", () => {
  const s = score(
    { niche: "I help first-time buyers in Avondale buy a 2-flat", instagram: "jane", links: {} },
    { checkedAt: NOW, instagram: null, youtube: null, google: { ok: false, reason: "not_connected" }, lofty: null, links: {}, notes: [] },
    1,
  );
  assert.ok(s.total >= 0 && s.total <= 100);
  assert.ok(["red", "yellow", "green"].includes(s.color));
  assert.ok(s.fixes.length > 0);
});
