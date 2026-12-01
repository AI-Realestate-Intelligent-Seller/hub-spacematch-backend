import assert from "node:assert/strict";
import { test } from "node:test";
import { mailingCsv, ownerKind, ownerOccupied, type Parcel, score, selectList, streetKey, yearsOwned } from "../../src/modules/seller-lists/seller-list.rank.js";

const NOW = new Date("2026-12-01T12:00:00Z");
let n = 0;
const parcel = (o: Partial<Parcel>): Parcel => ({
  pin: String(++n).padStart(14, "0"),
  cls: "203",
  propAddress: `${100 + n} W JEROME ST`,
  propCity: "CHICAGO",
  propZip: "60645",
  ownerName: "JANE DOE",
  mailAddress: `${100 + n} WEST JEROME`,
  mailCity: "CHICAGO",
  mailState: "IL",
  mailZip: "60645",
  marketValue: 400_000,
  lastSaleDate: "2010-05-01",
  lastSalePrice: 200_000,
  ...o,
});
const filters = { years: 10, types: "both", top: 0, skipTrusts: true };

test("street key ignores direction spelling, suffix and unit", () => {
  assert.deepEqual(streetKey("2916 West Jerome St, Unit 2"), { num: "2916", name: "JEROME" });
  assert.deepEqual(streetKey("2916 W JEROME"), { num: "2916", name: "JEROME" });
  assert.equal(streetKey("PO BOX 12"), null);
});

test("owner-occupied = mail goes to the property (same number, street and ZIP)", () => {
  assert.equal(ownerOccupied({ propAddress: "2916 W JEROME ST", mailAddress: "2916 WEST JEROME", propZip: "60645", mailZip: "60645" }), true);
  assert.equal(ownerOccupied({ propAddress: "2916 W JEROME ST", mailAddress: "500 N MICHIGAN AVE", propZip: "60645", mailZip: "60611" }), false);
  assert.equal(ownerOccupied({ propAddress: "2916 W JEROME ST", mailAddress: "2916 W JEROME ST", propZip: "60645", mailZip: "33139" }), false);
});

test("owner kinds: people, companies, trusts, no name", () => {
  assert.equal(ownerKind("NICK NGUYEN"), "person");
  assert.equal(ownerKind("JEROME HOLDINGS LLC"), "company");
  assert.equal(ownerKind("CHICAGO TITLE LAND TRUST CO"), "company");
  assert.equal(ownerKind("MARY SMITH TRUST"), "trust");
  assert.equal(ownerKind("TAXPAYER OF 2916 W JEROME"), "none");
});

test("years owned; no sale on record = bought before 1999", () => {
  assert.equal(yearsOwned("2010-05-01", NOW), 16);
  assert.equal(yearsOwned(undefined, NOW), 28);
});

test("score rewards tenure and equity", () => {
  const long = score({ yearsOwned: 20, marketValue: 500_000, lastSalePrice: 200_000 });
  const recent = score({ yearsOwned: 2, marketValue: 410_000, lastSalePrice: 400_000 });
  assert.ok(long > recent);
  assert.equal(score({ yearsOwned: 20, marketValue: 400_000, lastSalePrice: 200_000 }), 100);
  assert.equal(score({ yearsOwned: 10, marketValue: 300_000, lastSalePrice: 300_000 }), 30);
});

test("filters: companies, absentee owners, short tenure, trusts, parking units, homes on the market", () => {
  const keep = parcel({});
  const parcels = [
    keep,
    parcel({ ownerName: "ACME PROPERTIES LLC" }),
    parcel({ mailAddress: "1 N STATE ST", mailZip: "60602" }),
    parcel({ lastSaleDate: "2022-01-01" }),
    parcel({ ownerName: "JOHN ROE TRUST" }),
    parcel({ cls: "299", marketValue: 25_000 }),
    parcel({ cls: "590" }),
  ];
  const onMarket = parcel({});
  const r = selectList({ parcels: [...parcels, onMarket], filters, zips: ["60645"], onMarket: new Set([`${onMarket.propAddress.split(" ")[0]}|JEROME|60645`]), now: NOW });
  assert.deepEqual(r.homes.map(h => h.pin), [keep.pin]);
  assert.equal(r.summary.total, 1);
  assert.equal(r.summary.zips[0]?.clean, 1);
});

test("one card per owner; half = houses and condos split, top N per ZIP, designs assigned", () => {
  const houses = Array.from({ length: 6 }, (_, i) => parcel({ marketValue: 300_000 + i * 100_000 }));
  const condos = Array.from({ length: 6 }, () => parcel({ cls: "299", marketValue: 250_000 }));
  const dupe = { ...houses[0]!, pin: "99999999999999" };
  const r = selectList({ parcels: [...houses, ...condos, dupe], filters: { ...filters, types: "half", top: 4 }, zips: ["60645"], now: NOW });
  assert.equal(r.homes.length, 4);
  assert.equal(r.homes.filter(h => h.homeType === "house").length, 2);
  assert.equal(r.homes.filter(h => h.homeType === "condo").length, 2);
  assert.ok(r.homes.every(h => (h.homeType === "condo" ? h.design === "market" : h.design === "launch" || h.design === "value")));
  const all = selectList({ parcels: [...houses, dupe], filters, zips: ["60645"], now: NOW });
  assert.equal(all.homes.length, 6); // the duplicate owner+address was dropped
  assert.equal(all.homes.find(h => h.marketValue === 800_000)?.design, "launch"); // top quarter by value
});

test("building order keeps only owners at those addresses, condos, any tenure", () => {
  const inside = parcel({ cls: "299", propAddress: "2800 N LAKE SHORE DR 1203", mailAddress: "2800 N LAKE SHORE DR 1203", propZip: "60657", mailZip: "60657", lastSaleDate: "2024-01-01" });
  const outside = parcel({ cls: "299", propZip: "60657", mailZip: "60657" });
  const r = selectList({ parcels: [inside, outside], filters: { ...filters, years: 0, types: "condo" }, zips: ["60657"], buildings: [{ address: "2800 N Lake Shore Dr", zip: "60657" }], now: NOW });
  assert.deepEqual(r.homes.map(h => h.pin), [inside.pin]);
  assert.equal(r.summary.buildings?.[0]?.inList, 1);
});

test("mailing CSV: title-cased name and address, design id", () => {
  const csv = mailingCsv(selectList({ parcels: [parcel({ ownerName: "NICK NGUYEN", propAddress: "2906 W JEROME ST", mailAddress: "2906 W JEROME ST" })], filters, zips: ["60645"], now: NOW }).homes);
  assert.match(csv, /^Name,Address,City,State,Zip,Design Id\r\nNick Nguyen,2906 W Jerome St,Chicago,IL,60645,(launch|value)\r\n$/);
});
