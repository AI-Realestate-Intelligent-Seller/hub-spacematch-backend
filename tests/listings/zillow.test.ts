import assert from "node:assert/strict";
import { test } from "node:test";
import { hubStatusFromZillow, parsePastedZillow, parseZillowPage, proxyFor } from "../../src/modules/listings/listing.zillow.js";
import { htmlToText, parseForwardingConfirmation, parseZillowDaily } from "../../src/shared/zillow-report-parse.js";

const html = (o: Record<string, unknown>) => `<script>{"gdpClientCache":"{\\"homeStatus\\":\\"${o.status}\\",\\"price\\":${o.price},\\"contingentListingType\\":${o.contingent ?? "null"}}"}</script>`;

test("reads views, saves, days, status and a price that is shown on the page", () => {
  const s = parseZillowPage("$549,000 3 beds 12 days on Zillow | 1,204 views | 37 saves", html({ status: "FOR_SALE", price: 549000 }));
  assert.deepEqual(s, { views: 1204, saves: 37, daysOnZillow: 12, homeStatus: "FOR_SALE", price: 549000 });
});

test("drops an embedded price that isn't shown (another home's) and flags contingent", () => {
  const s = parseZillowPage("$549,000 · 5 hours on Zillow · 80 views · 2 saves", html({ status: "FOR_SALE", price: 610000, contingent: '"UNDER_CONTRACT"' }));
  assert.equal(s?.price, undefined);
  assert.equal(s?.daysOnZillow, 0);
  assert.equal(s?.contingent, true);
});

test("no views/saves block → null", () => {
  assert.equal(parseZillowPage("Off market · Zestimate $500,000", html({ status: "OFF_MARKET", price: 500000 })), null);
});

test("maps Zillow status to Hub status", () => {
  assert.equal(hubStatusFromZillow("FOR_SALE"), "Active");
  assert.equal(hubStatusFromZillow("FOR_SALE", true), "Under contract");
  assert.equal(hubStatusFromZillow("PENDING"), "Under contract");
  assert.equal(hubStatusFromZillow("RECENTLY_SOLD"), "Closed");
  assert.equal(hubStatusFromZillow("COMING_SOON"), "Coming soon");
  assert.equal(hubStatusFromZillow("OFF_MARKET"), undefined);
});

// ---------- Daily Listing Report emails ----------

const reportHtml = `<html><style>.x{color:red}</style><body><table><tr><td>Your daily listing report is here for 6454 N Sacramento Ave #1, Chicago, IL 60645.</td></tr>
<tr><td>Wednesday you had...</td></tr><tr><td><b>1,072</b>&nbsp;Views</td><td><b>14</b> Saves</td></tr></table></body></html>`;
// Sent Thursday 2026-11-26 7:05am Chicago (13:05 UTC) → the numbers are for Wednesday 2026-11-25.
const thursdayMorning = Date.parse("2026-11-26T13:05:00Z");

test("reads a Daily Listing Report email (HTML part)", () => {
  const p = parseZillowDaily("Your Daily Listing Report: 6454 N Sacramento Ave #1, Chicago, IL 60645", htmlToText(reportHtml), thursdayMorning);
  assert.deepEqual(p, { address: "6454 N Sacramento Ave #1, Chicago, IL 60645", day: "2026-11-25", views: 1072, saves: 14 });
});

test("reads a forwarded report and takes the address from the subject when the body lacks it", () => {
  const body = htmlToText("<p>---------- Forwarded message ---------</p><p>Monday you had... 9 Views 1 Save</p>");
  const p = parseZillowDaily("Fwd: Your Daily Listing Report: 5950 S Sangamon St, Chicago, IL 60621", body, Date.parse("2026-11-24T14:00:00Z"));
  assert.deepEqual(p, { address: "5950 S Sangamon St, Chicago, IL 60621", day: "2026-11-23", views: 9, saves: 1 });
});

test("ignores other emails", () => {
  assert.equal(parseZillowDaily("Your weekly market update", "Wednesday you had 3 views 1 save", thursdayMorning), null);
  assert.equal(parseZillowDaily("Your Daily Listing Report: 1 Main St", "No activity yesterday", thursdayMorning), null);
});

test("reads a Gmail forwarding confirmation subject", () => {
  assert.deepEqual(parseForwardingConfirmation("(#123456789) Gmail Forwarding Confirmation - Receive Mail from Agent@Gmail.com"), { code: "123456789", from: "agent@gmail.com" });
  assert.equal(parseForwardingConfirmation("Hello"), null);
});

// ---------- Paste from Zillow ----------
const pasted = `Skip main content Zillow Buy Rent Sell Home Loans
For sale
$329,000
2 bd 1 ba 1,050 sqft
6454 N Sacramento Ave #1, Chicago, IL 60645
Est. $2,210/mo
Condo Built in 1925
Similar homes $310,000 2 bd
18 days on Zillow | 1,342 views | 41 saves |`;

test("paste: reads views, saves, days and the price shown before the beds", () => {
  const r = parsePastedZillow(pasted, "6454 N Sacramento Ave #1, Chicago, IL 60645");
  assert.ok("stats" in r);
  assert.deepEqual(r.stats, { views: 1342, saves: 41, daysOnZillow: 18, price: 329000 });
});

test("paste: refuses another home's page", () => {
  const r = parsePastedZillow(pasted, "5950 S Sangamon St, Chicago, IL 60621");
  assert.ok("error" in r && /doesn't look like the Zillow page for 5950 S Sangamon St/.test(r.error));
});

test("paste: explains what to copy when there are no views/saves", () => {
  const r = parsePastedZillow("6454 N Sacramento Ave $329,000 2 bd", "6454 N Sacramento Ave #1, Chicago, IL 60645");
  assert.ok("error" in r && /Ctrl\+A/.test(r.error));
});

// ---------- Proxy ----------

test("proxy URL → Playwright proxy, {session} replaced, credentials decoded", () => {
  assert.equal(proxyFor(undefined), undefined);
  assert.deepEqual(proxyFor("http://cust-session-{session}:p%40ss@gate.example.com:7000", "abc123"), { server: "http://gate.example.com:7000", username: "cust-session-abc123", password: "p@ss" });
  const a = proxyFor("http://u-{session}:p@gate.example.com:7000")!.username;
  const b = proxyFor("http://u-{session}:p@gate.example.com:7000")!.username;
  assert.notEqual(a, b); // a new session (IP) every attempt
  assert.deepEqual(proxyFor("socks5://gate.example.com:1080"), { server: "socks5://gate.example.com:1080" });
});
