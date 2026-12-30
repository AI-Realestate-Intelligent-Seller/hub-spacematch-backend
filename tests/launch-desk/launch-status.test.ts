import assert from "node:assert/strict";
import { test } from "node:test";
import { launchTimeline, type StatusInput } from "../../src/modules/launch-desk/launch-status.js";

const TODAY = "2026-12-30";
const fresh: StatusInput = {
  listing: { status: "Preparing", steps: [], copy: {}, facts: {}, mlsNumber: null, mlsStatus: null, tanAt: null, tanBy: null, liveDate: null, links: {} },
  photos: 0, videos: 0, ads: [], orders: [], openHouses: [], signins: 0, today: TODAY,
};
const run = (listing: Partial<StatusInput["listing"]>, rest: Partial<StatusInput> = {}) => {
  const steps = launchTimeline({ ...fresh, ...rest, listing: { ...fresh.listing, ...listing } });
  return { step: (k: string) => steps.find(s => s.key === k)!, states: steps.map(s => `${s.key}:${s.state}`) };
};

test("a new listing waits on the agent, everything else is next", () => {
  assert.deepEqual(run({}).states, ["media:now", "copy:now", "mls:next", "tan:next", "comingSoon:next", "live:next", "landing:next", "reel:next", "ads:next", "openHouse:next", "day7:next", "day14:next"]);
});

test("photos and approved copy pass it to the office", () => {
  const r = run({ copy: { remarks: "x", approvedAt: "2026-12-29T10:00:00.000Z" } }, { photos: 3 });
  assert.equal(r.step("mls").state, "now");
  assert.equal(r.step("tan").state, "now");
});

test("a planned live date that passed needs a look", () => {
  assert.equal(run({ liveDate: "2026-12-29" }).step("live").state, "problem");
  assert.equal(run({ liveDate: TODAY }).step("live").when, "Today");
});

test("live: missing MLS # is flagged, skipped steps are skipped, reports follow the live date", () => {
  const r = run({ status: "Active", liveDate: "2026-12-20" });
  assert.equal(r.step("mls").state, "problem");
  assert.equal(r.step("tan").state, "skip");
  assert.equal(r.step("live").state, "done");
  assert.deepEqual([r.step("day7").state, r.step("day7").day], ["now", "2026-12-27"]);
  assert.deepEqual([r.step("day14").state, r.step("day14").day], ["next", "2027-01-03"]);
});

test("ads follow the order, then the campaign", () => {
  const order = (status: string) => run({}, { orders: [{ status, tier: "signature", createdAt: new Date() }] }).step("ads").state;
  assert.deepEqual(["requested", "approved", "live", "declined", "cancelled"].map(order), ["now", "now", "done", "problem", "next"]);
  assert.equal(run({}, { ads: [{ channel: "website", status: "running", startDate: null }] }).step("ads").state, "next"); // website visits aren't an ad
  assert.equal(run({}, { ads: [{ channel: "meta", status: "running", startDate: null }] }).step("ads").detail, "Instagram and Facebook");
});

test("open house: needs a host, hosted, held", () => {
  const oh = (date: string, hostName: string | null) => run({}, { openHouses: [{ date, start: "11:00", end: "13:30", hostName }] }).step("openHouse");
  assert.deepEqual([oh("2027-01-02", null).state, oh("2027-01-02", null).when], ["problem", "11 AM to 1:30 PM · needs a host"]);
  assert.equal(oh("2027-01-02", "Ann").state, "next");
  assert.deepEqual([oh("2026-12-28", "Ann").state, oh("2026-12-28", "Ann").day], ["done", "2026-12-28"]);
});
