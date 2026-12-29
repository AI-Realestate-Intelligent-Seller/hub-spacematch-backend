import assert from "node:assert/strict";
import { test } from "node:test";
import { keyProblem } from "../../src/modules/lob-connections/lob-connection.service.js";
import { settled } from "../../src/modules/mailers/mail-order.service.js";

test("the pasted Lob keys", () => {
  assert.equal(keyProblem("test_abcdefghij1234", ""), null);
  assert.equal(keyProblem("test_abcdefghij1234", "live_abcdefghij1234"), null);
  assert.match(keyProblem("live_abcdefghij1234", "")!, /starts with test_/);
  assert.match(keyProblem("test_abcdefghij1234", "test_abcdefghij1234")!, /starts with live_/);
  assert.match(keyProblem("test_pub_abcdefghij1234", "")!, /publishable/);
  assert.match(keyProblem("", "live_abcdefghij1234")!, /starts with test_/);
});

test("cards on the agent's own Lob wait until the list is paid", () => {
  const pay = (code: string, status: "awaiting" | "sent" | "confirmed" | "waived") => ({ payment: { code, amount: 5, status, createdAt: "" } });
  assert.equal(settled({ payment: null }, { amount: 0, code: "SL-1" }), true); // a free list: nothing to pay
  assert.equal(settled(pay("SL-1", "awaiting"), { amount: 5, code: "SL-1" }), false);
  assert.equal(settled(pay("SL-1", "sent"), { amount: 5, code: "SL-1" }), false);
  assert.equal(settled(pay("SL-1", "confirmed"), { amount: 5, code: "SL-1" }), true);
  assert.equal(settled(pay("SL-0", "confirmed"), { amount: 5, code: "SL-1" }), false); // another payment
});
