// npm run test:daily-tools — the rules behind Past clients of the day, buyer matches and the hot sheet (pure, fake feeds).
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Buyer, buildSnapshot, calendarDate, matchOneMember, pickPastClients } from "../../src/modules/daily-clients/daily-client.defs.js";
import { readLeads, readTransactions } from "../../src/modules/daily-clients/daily-client.service.js";
import { eventsOf, fitsBuyer, type HotRow, NEEDED_FIELDS } from "../../src/modules/hot-sheets/hot-sheet.defs.js";
import { collect } from "../../src/modules/hot-sheets/hot-sheet.service.js";
import { streetKey } from "../../src/modules/mailers/one-home.service.js";
import { chicagoMidnight } from "../../src/shared/chicago.js";

const DAY = "2026-12-30";
const lead = (o: object) => ({ leadId: 1, assignedUserId: 7, firstName: "Ana", lastName: "Diaz", stage: "Closed", ...o });

test("a Lofty member is matched only when exactly one fits", () => {
  const m = [{ id: 1, email: "a@x.com", firstName: "Sam", lastName: "Lee" }, { id: 2, email: "b@x.com", firstName: "Sam", lastName: "Lee" }, { id: 3, firstName: "Jo", lastName: "Park", phoneNumber: "+1 (312) 555-0100" }];
  assert.equal(matchOneMember(m, { email: "A@x.com", name: "Other" })?.id, 1);
  assert.equal(matchOneMember(m, { email: "sam@hub.com", name: "Sam Lee" }), undefined);
  assert.equal(matchOneMember(m, { email: "jo@hub.com", name: "Joanna Park", phone: "3125550100" })?.id, 3);
  assert.equal(matchOneMember(m, { email: "z@hub.com", name: "" }), undefined);
});

test("dates: impossible ones are dropped", () => {
  assert.equal(calendarDate("Dec 19, 1980"), "1980-12-19");
  assert.equal(calendarDate("2026-02-30"), undefined);
  assert.equal(calendarDate("Feb 30, 1980"), undefined);
  assert.equal(calendarDate(0), undefined);
  assert.equal(calendarDate(Date.parse("2026-12-30T03:00:00Z")), "2026-12-29"); // still the 29th in Chicago
});

test("only the agent's own, contactable leads count", () => {
  const s = buildSnapshot([
    lead({}), lead({ leadId: 2, assignedUserId: 8 }), lead({ leadId: 3, cannotText: true }), lead({ leadId: 4, stage: "Active Client" }), lead({ leadId: 5, stage: "Active Client" }),
    lead({ leadId: 6, stage: "New", leadTypes: [2], leadInquiry: { priceMax: 500000, locations: [{ zipCode: "60614-1234" }] } }),
    lead({ leadId: 7, stage: "New", leadTypes: [2], leadInquiry: { priceMax: 500000 } }),
  ], [{ leadId: 4, transactionStatus: "Closed", closeDate: "2024-12-30", transactionType: "Purchase", transactionName: "1 Elm St" }, { leadId: 5, transactionStatus: "Pending" }], 7, DAY);
  assert.deepEqual(s.pastClients.map(p => p.leadId), ["1", "4"]);
  assert.deepEqual(s.buyers.map(b => [b.leadId, b.locations[0]!.zip]), [["6", "60614"]]);
  assert.deepEqual([s.stats.buyers, s.stats.usableBuyers], [2, 1]);
});

test("picks: birthday, anniversary, then longest wait; at most 3", () => {
  const p = (leadId: string, o: object = {}) => ({ leadId, name: `C${leadId} X`, closed: [], ...o });
  const picks = pickPastClients([
    p("1", { lastTouch: 50 }), p("2", { lastTouch: 10 }), p("3", { closed: [{ day: "2025-12-30", address: "1 Elm St", type: "Purchase" }] }),
    p("4", { birthday: "1980-12-30" }), p("5", { closed: [{ day: DAY }], lastTouch: 99 }),
  ], DAY, { 2: { lastShownAt: 60 } });
  assert.deepEqual(picks.map(x => [x.leadId, x.reason]), [["4", "birthday"], ["3", "anniversary"], ["1", "checkin"]]);
  assert.equal(picks[1]!.why, "Bought 1 Elm St 1 year ago today");
});

test("a half-read Lofty list is an error, not a short list", async () => {
  const pages = (list: unknown[]) => { let i = 0; return (async () => list[Math.min(i++, list.length - 1)]) as never; };
  const page = (ids: number[], total: number, scrollId?: string) => ({ leads: ids.map(leadId => ({ leadId })), _metadata: { total, scrollId } });
  assert.equal((await readLeads(pages([page([1, 2], 3, "s"), page([3], 3)]), 7)).length, 3);
  await assert.rejects(readLeads(pages([page([1, 2], 3, "s")]), 7)); // same page for ever
  await assert.rejects(readLeads(pages([page([1], 3)]), 7));
  await assert.rejects(readTransactions(pages([{ pageData: [{}], totalCount: 5 }, { pageData: [], totalCount: 5 }])));
});

const W = { start: chicagoMidnight("2026-12-29"), end: chicagoMidnight(DAY) };
const NOON = "2026-12-29T18:00:00Z";
const mls = (o: object = {}) => ({
  ListingId: "MRD123", StandardStatus: "Active", MlsStatus: "New", ListPrice: 500000, PreviousListPrice: null, StatusChangeTimestamp: "2026-11-01T00:00:00Z",
  PriceChangeTimestamp: "2026-11-01T00:00:00Z", OriginalEntryTimestamp: "2026-11-01T00:00:00Z", MLSAreaMajor: "8007 - Lincoln Park", PostalCode: "60614", UnparsedAddress: "1 N Elm St, Chicago, IL",
  City: "Chicago", StateOrProvince: "IL", BedroomsTotal: 3, BathroomsFull: 2, BathroomsHalf: 1, PropertySubType: "Condo", ...o,
});
const kinds = (o: object) => eventsOf(mls(o), W, new Set()).map(e => e.kind);

test("Chicago midnights, also when the clocks change", () => {
  assert.equal(new Date(W.start).toISOString(), "2026-12-29T06:00:00.000Z");
  assert.equal(chicagoMidnight("2026-03-09") - chicagoMidnight("2026-03-08"), 23 * 36e5);
  assert.equal(chicagoMidnight("2026-11-02") - chicagoMidnight("2026-11-01"), 25 * 36e5);
});

test("MLS records become the right changes, only inside yesterday", () => {
  assert.deepEqual(kinds({}), []);
  assert.deepEqual(kinds({ OriginalEntryTimestamp: NOON }), ["new"]);
  assert.deepEqual(kinds({ OriginalEntryTimestamp: "2026-12-30T07:00:00Z" }), []);
  assert.deepEqual(kinds({ PriceChangeTimestamp: NOON, PreviousListPrice: 550000 }), ["price"]);
  assert.deepEqual(kinds({ StatusChangeTimestamp: NOON, MlsStatus: "Back on Market" }), ["back"]);
  assert.deepEqual(kinds({ StatusChangeTimestamp: NOON, StandardStatus: "Canceled" }), ["off"]);
  assert.deepEqual(kinds({ StatusChangeTimestamp: NOON, StandardStatus: "Pending" }), []);
  assert.deepEqual(kinds({ OriginalEntryTimestamp: NOON, MlsStatus: "Private" }), []);
  assert.deepEqual(kinds({ OriginalEntryTimestamp: NOON, MLSAreaMajor: "9999", PostalCode: "60000" }), []);
  const [row] = eventsOf(mls({ OriginalEntryTimestamp: NOON }), W, new Set(["60614"]));
  assert.deepEqual([row!.mls, row!.street, row!.baths, row!.areas, row!.propertyType], ["123", "1 N Elm St", 2.5, ["chicago", "lincolnpark", "60614"], "Condo"]);
});

test("a feed without a needed field stops the pull", async () => {
  const feed = async function* (...rows: object[]) { yield rows as Record<string, unknown>[]; };
  assert.equal((await collect(feed(mls({ OriginalEntryTimestamp: NOON })), W, [])).length, 1);
  for (const f of NEEDED_FIELDS) await assert.rejects(collect(feed(mls({ [f]: undefined })), W, []), new RegExp(f));
  await assert.rejects(collect(feed(), W, []));
});

test("a buyer fits only if everything they saved is met", () => {
  const [row] = eventsOf(mls({ OriginalEntryTimestamp: NOON }), W, new Set()) as [HotRow];
  const buyer = (o: object = {}): Buyer => ({ leadId: "1", name: "Ana Diaz", max: 600000, types: [], locations: [{ city: "Chicago" }], ...o });
  const fits = (o: object, r: object = {}) => fitsBuyer(buyer(o), { ...row, ...r });
  assert.ok(fits({}) && fits({ min: 400000, beds: 3, baths: 2.5, types: ["condo"] }) && fits({ locations: [{ zip: "60614" }] }) && fits({ locations: [{ neighborhood: "Lincoln Park", city: "Chicago" }] }));
  assert.ok(!fits({ max: 400000 }) && !fits({ beds: 4 }) && !fits({ types: ["Townhouse"] }) && !fits({ beds: 3 }, { beds: undefined }));
  assert.ok(!fits({ locations: [{ zip: "60657", city: "Chicago" }] }) && !fits({ locations: [{ city: "Chicago", state: "IN" }] }) && !fits({ locations: [{ neighborhood: "Lake View" }] }));
  assert.ok(fits({}, { kind: "price", oldPrice: 550000 }) && !fits({}, { kind: "price", oldPrice: 450000 }) && !fits({}, { kind: "price" }) && !fits({}, { kind: "off" }));
});

test("the same street written two ways", () => {
  assert.equal(streetKey("1 North Elm Street #2"), streetKey("1 N Elm St Unit 2"));
  assert.notEqual(streetKey("1 N Elm St Unit 2"), streetKey("1 N Elm St Unit 3"));
});
