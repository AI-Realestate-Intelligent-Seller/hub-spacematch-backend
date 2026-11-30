// The exact test emails given to the team for the ShowingTime scan (see listing.showingtime-mail.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShowingTime } from "../../src/shared/showingtime-parse.js";
import { parsedShowingBody } from "../../src/modules/listings/listing.validation.js";

const showingSubject = "SHOWING CONFIRMED | 6454 N Sacramento Ave #1, Chicago, IL 60645 Wed, December 2, 2026 11:30 AM";
const showingBody = `Your showing has been confirmed.

6454 N Sacramento Ave #1, Chicago, IL 60645
Wed, December 2, 2026 11:30 AM - 12:00 PM

Appointment Details
Showing type: First showing`;

const feedbackSubject = "FEEDBACK RECEIVED | 6454 N Sacramento Ave #1, Chicago, IL 60645";
const feedbackBody = `Feedback has been received for your listing.

6454 N Sacramento Ave #1, Chicago, IL 60645
Showing: Wed, December 2, 2026 11:30 AM - 12:00 PM

1. Is your buyer interested in this listing? Somewhat interested
2. What is your buyer's opinion of the price? A little high
3. How would you rate this listing? 4
4. How was your showing experience? Smooth, easy access
5. Additional comments: Loved the kitchen, bedrooms felt small.

Publish to Seller

Buyer's Agent Details
Jane Doe
Acme Realty`;

test("test email 1: showing confirmed", () => {
  const p = parseShowingTime(showingSubject, showingBody);
  assert.equal(p?.kind, "showing");
  assert.equal(p?.address, "6454 N Sacramento Ave #1, Chicago, IL 60645");
  assert.equal(p?.when, "Wed, December 2, 2026 11:30 AM - 12:00 PM");
  assert.ok(parsedShowingBody.safeParse(p).success);
});

test("test email 2: feedback received", () => {
  const p = parseShowingTime(feedbackSubject, feedbackBody);
  assert.equal(p?.kind, "feedback");
  assert.equal(p?.address, "6454 N Sacramento Ave #1, Chicago, IL 60645");
  assert.equal(p?.interest, "Somewhat interested");
  assert.equal(p?.priceOpinion, "A little high");
  assert.equal(p?.rating, "4");
  assert.equal(p?.experience, "Smooth, easy access");
  assert.equal(p?.comments, "Loved the kitchen, bedrooms felt small.");
  assert.equal(p?.buyerAgent, "Jane Doe (Acme Realty)");
  assert.equal(p?.answers.length, 5);
  assert.ok(parsedShowingBody.safeParse(p).success);
});

test("forwarded and cancelled subjects", () => {
  assert.equal(parseShowingTime(`Fwd: ${showingSubject}`, showingBody)?.kind, "showing");
  assert.equal(parseShowingTime(showingSubject.replace("CONFIRMED", "CANCELLED"), showingBody)?.kind, "cancelled");
  assert.equal(parseShowingTime("Lunch on Friday?", showingBody), null);
});
