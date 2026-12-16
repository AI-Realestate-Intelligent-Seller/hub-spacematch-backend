// Listing addresses keep the state they were given (any US state); Illinois only when none is given.
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatFreeAddress } from "../../src/shared/address.js";

test("address: any US state is kept, not turned into IL", () => {
  assert.equal(formatFreeAddress("4826 E Magnus Dr, San Tan Valley, AZ 85140"), "4826 E Magnus Dr, San Tan Valley, AZ 85140");
  assert.equal(formatFreeAddress("12 main street, boulder co 80302"), "12 Main St, Boulder, CO 80302");
  assert.equal(formatFreeAddress("950 michigan ave, evanston il 60202"), "950 Michigan Ave, Evanston, IL 60202");
});

test("address: no state given still means Illinois", () => {
  assert.equal(formatFreeAddress("2147 W Thomas St, Chicago 60622"), "2147 W Thomas St, Chicago, IL 60622");
});
