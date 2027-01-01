// The listing presentation made on the server, from the Hub's own blank pages (frontend/public/decks).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { type DeckFile, deckName, listingDeck } from "../../src/modules/documents/document.deck.js";

const local: DeckFile = path => readFile(new URL(`../../../frontend/public/decks/${path}`, import.meta.url)).then(b => new Uint8Array(b), () => null);
const agent = { name: "Pat Example", email: "pat@example.com", phone: "(312) 555-0100" };

test("every deck is made, for agents with and without their own page", async () => {
  for (const [kind, pages] of [["pre", 18], ["appt", 36], ["full", 45]] as const) {
    const made = await listingDeck({ kind, agent, seller: "José & Ann Núñez", address: "12 Oak St", date: "2027-01-05" }, local);
    assert.equal(made.pages, pages);
    assert.equal((await PDFDocument.load(made.bytes)).getTitle(), `${{ pre: "Pre-Listing Package", appt: "Appointment Deck", full: "Full Master Deck" }[kind]} — Pat Example, SpaceMatch Inc.`);
  }
  const own = await listingDeck({ kind: "appt", agent: { ...agent, name: "Michael Kang" } }, local); // nothing known about the seller
  assert.equal(own.pages, 36);
});

test("missing pages are said, not an empty file", async () => {
  await assert.rejects(listingDeck({ kind: "pre", agent }, async () => null), /couldn't be loaded/);
  assert.equal(deckName({ kind: "pre", agent, address: "12 Oak St., #3" }), "SpaceMatch PreListingPackage 12 Oak St 3");
});
