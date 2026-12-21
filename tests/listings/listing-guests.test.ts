import assert from "node:assert/strict";
import test from "node:test";
import { onListingTeam } from "../../src/modules/listings/listing.service.js";
import { newCheckCode } from "../../src/modules/open-houses/open-house.service.js";
import { formById } from "../../src/modules/forms/form-catalog.js";

test("listing membership matches primary and co-agent emails, never display names", () => {
  const listing = {
    agentEmail: "primary@example.com",
    coAgents: [{ email: "second@example.com", name: "Alex" }, { email: "third@example.com", name: "Alex" }],
  };
  for (const email of ["primary@example.com", "SECOND@example.com", "third@example.com"]) {
    assert.ok(onListingTeam(listing, email));
  }
  assert.equal(onListingTeam(listing, "alex@example.com"), false);
  assert.equal(onListingTeam({ ...listing, coAgents: [] }, "second@example.com"), false);
});

test("event passes exhaust all three-digit codes without reuse", () => {
  const taken = new Set<string>();
  for (let i = 0; i < 900; i++) {
    const code = newCheckCode(taken);
    assert.match(code, /^[1-9]\d{2}$/);
    assert.ok(!taken.has(code));
    taken.add(code);
  }
  assert.throws(() => newCheckCode(taken), /900/);
});

test("cash buyers and open house guests use the client lead inbox", () => {
  for (const id of ["cash-buyer", "open-house-signin"]) {
    const form = formById(id)!;
    assert.equal(form.audience, "client");
    assert.equal(form.lead, true);
    assert.ok(form.fields.some(f => f.id === "fullName" && f.required));
    for (const field of ["phone", "email"]) assert.ok(form.fields.some(f => f.id === field));
  }
});
