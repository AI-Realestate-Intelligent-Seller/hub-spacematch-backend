import assert from "node:assert/strict";
import { test } from "node:test";
import { hasUnit, miles, type NearHome, pickHomes, walkingOrder } from "../../src/modules/mailers/hand-deliver.rules.js";
import { marketKey } from "../../src/modules/seller-lists/seller-list.rank.js";

const H = (n: number, o: Partial<NearHome> = {}): NearHome => {
  const propAddress = o.propAddress ?? `${n} W OAK ST`;
  return { pin: String(n), cls: "203", propAddress, propCity: "CHICAGO", propZip: "60614", ownerName: `OWNER${n} SMITH`, mailAddress: propAddress, mailCity: "CHICAGO", mailState: "IL", mailZip: "60614", lat: 41.9, lng: -87.6 + n / 10000, ...o };
};

test("picks owner-occupied homes, one per owner, nearest first", () => {
  const homes = [
    H(1), H(2, { ownerName: "ACME LLC" }), H(3, { mailAddress: "9 ELM ST" }), H(4), H(5, { ownerName: "OWNER4 SMITH", mailAddress: "4 W OAK ST", propAddress: "4 W OAK ST" }),
    H(6, { cls: "299" }), H(7, { ownerName: "TAXPAYER OF" }), H(11, { ownerName: "LOT 2142 AN ILLINOIS" }), H(8), H(9), H(10),
  ];
  const skip = new Set([marketKey("8 W Oak St", "60614")]);
  assert.deepEqual(pickHomes(homes, { count: 3, condos: false, skip }).map(h => h.pin), ["1", "4", "9"]);
  assert.ok(pickHomes(homes, { count: 9, condos: true, skip }).some(h => h.pin === "6"));
  // Another unit in the listing's own building still gets a card.
  assert.equal(pickHomes([H(8, { cls: "299" })], { count: 5, condos: true, skip }).length, 1);
});

test("walks a street in order and keeps a building together", () => {
  const street = [5, 2, 9, 1, 7, 3].map(n => H(n));
  const tower = ["12", "2", "7"].map((u, i) => H(20 + i, { propAddress: `400 W OAK ST ${u}`, lng: -87.6 + 4 / 10000 }));
  const { route, miles: total } = walkingOrder([...street, ...tower], { lat: 41.9, lng: -87.6 });
  assert.deepEqual(route.map(h => h.propAddress.split(" ").at(-1) === "ST" ? h.pin : `u${h.propAddress.split(" ").at(-1)}`), ["1", "2", "3", "u2", "u7", "u12", "5", "7", "9"]);
  assert.equal(total, Math.round(miles({ lat: 41.9, lng: -87.6 }, H(9)) * 10) / 10);
  assert.deepEqual(walkingOrder([], { lat: 0, lng: 0 }), { route: [], miles: 0 });
});

test("knows a condo address", () => {
  assert.equal(hasUnit("1960 N Lincoln Park W #2103, Chicago, IL"), true);
  assert.equal(hasUnit("1960 N Lincoln Park W, Unit 2103, Chicago, IL"), true);
  assert.equal(hasUnit("2150 Ridge Ave, Evanston, IL 60201"), false);
});
