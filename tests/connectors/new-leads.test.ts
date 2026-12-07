// New Leads sync + next-step rules against a fake Lofty (no API key, no network, no database).
import assert from "node:assert/strict";
import { test } from "node:test";
import { kindOf, nextStep } from "../../src/modules/new-leads/new-leads.rules.js";
import { readLofty } from "../../src/modules/new-leads/new-leads.sync.js";

const NOW = Date.parse("2026-12-07T15:00:00Z");
const MIN = 60_000;
const DAY = 864e5;
const v1 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "GMT");

function fakeLofty() {
  const calls: string[] = [];
  const get = async <T>(path: string): Promise<T> => {
    calls.push(path);
    if (path.startsWith("/v1.0/leads?limit=100&offset=0")) {
      return {
        leads: [
          { leadId: 1, firstName: "Jane", lastName: "Seller", phones: ["3125550100"], source: "Peak Presence YouTube Ads", leadTypes: [1], stage: "New Lead", createTime: v1(NOW - 2 * 60 * MIN), tags: [{ tagName: "YouTube Seller" }, "Hot"], streetAddress: "1 Main St", city: "Chicago" },
          { leadId: 2, firstName: "Csv", source: "CSV", leadSource: 19212014, createTime: v1(NOW - MIN) }, // skipped source
          { leadId: 3, firstName: "Agent", emails: ["x@spacematchinc.com"], createTime: v1(NOW - MIN) }, // internal
          { leadId: 4, firstName: "Old", createTime: v1(NOW - 20 * DAY) }, // outside 14 days
          { leadId: 5, firstName: "Quiet", source: "Zillow", createTime: v1(NOW - DAY) },
        ],
      } as T;
    }
    if (path.startsWith("/v2.0/communication/agent?") && path.includes("type=TEXT")) {
      return {
        data: [
          { leadId: 1, eventType: "Text", direction: "Outbound", communicationType: "Auto", communicationTime: "2026-12-07T13:05:00GMT", status: "Delivered" },
          { leadId: 1, eventType: "Text", direction: "Inbound", communicationTime: "2026-12-07T14:50:00GMT" },
        ],
      } as T;
    }
    if (path.startsWith("/v2.0/communication/agent?")) return { data: [{ leadId: 5, eventType: "Call", direction: "Outbound", agentId: 77, communicationTime: "2026-12-07T10:00:00GMT", callOutcome: "No answer" }] } as T;
    if (path.startsWith("/v1.0/members")) return { members: [{ id: 77, firstName: "Cris", lastName: "Ops" }] } as T;
    if (path.startsWith("/v1.0/communication/text?leadId=1")) {
      return { texts: [{ textTime: "2026-12-07T14:50:00GMT", direction: "Inbound", textContent: "What is my home worth?" }, { textTime: "2026-12-07T13:05:00GMT", direction: "Outbound", textContent: "Hi Jane", textOutcome: "Delivered" }] } as T;
    }
    return {} as T;
  };
  return { get, calls };
}

test("new leads: kind from source", () => {
  assert.equal(kindOf("Peak Presence YouTube Ads"), "yt_seller");
  assert.equal(kindOf("Zillow"), "portal");
  assert.equal(kindOf("Something"), "other");
});

test("new leads: sync reads leads, feed and text bodies, GET only", async () => {
  const { get, calls } = fakeLofty();
  const { leads, fetched } = await readLofty(get, new Map(), NOW);
  assert.deepEqual(leads.map(l => l.loftyLeadId), ["1", "5"]);
  const jane = leads[0]!;
  assert.equal(jane.kind, "yt_seller");
  assert.deepEqual(jane.tags, ["YouTube Seller", "Hot"]);
  assert.equal(jane.street, "1 Main St, Chicago");
  assert.deepEqual(jane.comms?.map(c => [c.kind, c.text]), [["auto_text", "Hi Jane"], ["text_in", "What is my home worth?"]]);
  assert.equal(jane.comms?.[0]?.by, "Anna (Lofty AI)");
  assert.equal(jane.textCount, 2);
  assert.equal(leads[1]!.comms?.[0]?.by, "Cris Ops");
  assert.equal(fetched, 1);
  // The fake answers anything; the point is that only these read paths were asked for.
  assert.ok(calls.every(c => /^\/v1\.0\/(leads|members|communication\/text)\?|^\/v2\.0\/communication\/agent\?/.test(c)), calls.join("\n"));
});

test("new leads: unchanged feed keeps the stored timeline (no text refetch)", async () => {
  const { get, calls } = fakeLofty();
  const { leads, fetched } = await readLofty(get, new Map([["1", 2], ["5", 1]]), NOW);
  assert.equal(fetched, 0);
  assert.equal(leads[0]!.comms, undefined);
  assert.ok(!calls.some(c => c.includes("communication/text")));
});

test("new leads: next step", () => {
  const base = { createdAt: NOW - 2 * 60 * MIN, name: "Jane", phone: "3125550100", stage: "New Lead", comms: [] };
  assert.equal(nextStep({ ...base, comms: [{ at: NOW - 100 * MIN, kind: "auto_text" }, { at: NOW - 10 * MIN, kind: "text_in", text: "hi" }] }, NOW).id, "replied");
  assert.equal(nextStep({ ...base, comms: [{ at: NOW - 10 * MIN, kind: "text_in", text: "STOP" }] }, NOW).id, "optout");
  assert.equal(nextStep({ ...base, comms: [{ at: NOW - 100 * MIN, kind: "auto_text", status: "Undelivered" }] }, NOW).id, "undelivered");
  assert.equal(nextStep(base, NOW).id, "notext");
  assert.equal(nextStep({ ...base, createdAt: NOW - 5 * MIN }, NOW).id, "wait_anna");
  assert.equal(nextStep({ ...base, handled: "done" }, NOW).id, "done");
  assert.equal(nextStep({ ...base, comms: [{ at: NOW - 100 * MIN, kind: "auto_text" }, { at: NOW - 50 * MIN, kind: "hub_call" }] }, NOW).id, "stage");
});
