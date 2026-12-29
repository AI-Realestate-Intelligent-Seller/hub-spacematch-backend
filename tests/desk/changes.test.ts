// tsx --test tests/desk/changes.test.ts — what the Lead Desk history says was edited (pure).
import assert from "node:assert/strict";
import { test } from "node:test";
import { leadChanges } from "../../src/modules/desk/desk.changes.js";
import type { LeadData } from "../../src/modules/desk/desk.model.js";

const lead: LeadData = { source: "Office call", leadType: "seller", name: "Ana", phone: "312", details: { address: "1 Main", budget: "500k" }, history: [] };

test("lists each edited field with its old and new value", () => {
  assert.deepEqual(leadChanges(lead, { ...lead, phone: "773", email: "a@b.co", details: { address: "2 Main" } }), [
    { field: "Phone", from: "312", to: "773" },
    { field: "Email", from: "", to: "a@b.co" },
    { field: "Property address", from: "1 Main", to: "2 Main" },
    { field: "Budget", from: "500k", to: "" },
  ]);
});

test("blank and missing are the same, so an untouched save logs nothing", () => {
  assert.deepEqual(leadChanges(lead, { ...lead, email: "", notes: " ", details: { ...lead.details, lender: "" } }), []);
});
