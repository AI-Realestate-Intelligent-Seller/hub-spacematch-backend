import assert from "node:assert/strict";
import { test } from "node:test";
import { betterHomesLink, homesClickLinks, homesKind, homesPriceCents, homesProperty, homesSlugAddress, homesSubjectAddress, matchHomesListing } from "../../src/shared/homes-parse.js";
import { addressKey } from "../../src/shared/launch-steps.js";
import { updateListingBody } from "../../src/modules/listings/listing.validation.js";

const URL1 = "https://www.homes.com/property/7949-163rd-ct-tinley-park-il-unit-58/67c0cjz312jt7/";
const L = (address: string, o: object = {}) => ({ address, addressKey: addressKey(address), priceCents: null, links: {}, homesPage: null, ...o });
const none = { subjectAddress: null, property: null, priceCents: null };

test("reads real Homes.com subjects", () => {
  assert.equal(homesKind("Your Listing Is Now Live on Homes.com!"), "live");
  assert.equal(homesKind("Your listing, 7949 163rd Ct Unit 58 is now a Popular Property!"), "popular");
  assert.equal(homesKind("Your listing is now a Hot Property!"), "hot");
  assert.equal(homesKind("Your Matterport 3D Tour For 1641 Alexis Ct Is Now Live"), "tour");
  assert.equal(homesKind("Your Weekly Analytics Snapshot"), "other");
  assert.equal(homesSubjectAddress("Your listing, 7949 163rd Ct Unit 58 is now a Popular Property!"), "7949 163rd Ct Unit 58");
  assert.equal(homesSubjectAddress("Your listing is now a Hot Property!"), null);
});

test("cleans property links and refuses others", () => {
  assert.deepEqual(homesProperty(`${URL1}?l=6s06p3d1shbye&utm_source=Homes`), { url: URL1, slug: "7949-163rd-ct-tinley-park-il-unit-58", id: "67c0cjz312jt7" });
  assert.equal(homesProperty("https://www.homes.com/analytics/listing/ny1c1z9x07brp/?t=x"), null);
  assert.equal(homesProperty("https://evil.test/https://www.homes.com/property/a/67c0cjz312jt7/"), null);
  assert.equal(homesSlugAddress("unlisted-address"), null);
  assert.equal(updateListingBody.parse({ links: { homes: `${URL1}?utm_source=x` } }).links?.homes, URL1);
  assert.equal(updateListingBody.parse({ links: { homes: "" } }).links?.homes, null);
  assert.equal(updateListingBody.safeParse({ links: { homes: "https://www.zillow.com/homedetails/1" } }).success, false);
});

test("price and click links", () => {
  assert.equal(homesPriceCents("trending faster ... $2,200,000 5 Beds"), 220000000);
  assert.deepEqual(homesClickLinks('a https://click.email.homes.com/?qs=AAA b <a href="https://click.email.homes.com/?qs=BBB&amp;x=1">y</a> https://click.email.homes.com/?qs=AAA'),
    ["https://click.email.homes.com/?qs=AAA", "https://click.email.homes.com/?qs=BBB&x=1"]);
});

test("matches the right listing, or none", () => {
  const a = L("1960 N Lincoln Park W #2103, Chicago, IL", { priceCents: 50000000 });
  const b = L("1960 N Lincoln Park W #1804, Chicago, IL", { priceCents: 60000000 });
  const c = L("7949 163rd Ct, Tinley Park, IL 60477", { priceCents: 50000000 });
  const open = [a, b, c];
  const at = (e: object) => matchHomesListing(open, { ...none, ...e })?.listing;
  assert.equal(at({ subjectAddress: "1960 N Lincoln Park W Unit 1804" }), b);
  assert.equal(at({ subjectAddress: "1960 N Lincoln Park W Unit 99" }), undefined); // another unit, not ours
  assert.equal(at({ subjectAddress: "1960 N Lincoln Park W" }), undefined); // could be either
  assert.equal(at({ subjectAddress: "1960 N Lincoln Park W", priceCents: 60000000 }), b);
  assert.equal(at({ subjectAddress: "7949 163rd Ct Unit 58" }), c); // the Hub address has no unit
  assert.equal(at({ property: homesProperty(URL1) }), c);
  assert.equal(at({ priceCents: 60000000 }), b);
  assert.equal(at({ priceCents: 50000000 }), undefined); // two listings at that price
  assert.equal(at({ subjectAddress: "5 Other St", priceCents: 60000000 }), undefined);
  assert.equal(matchHomesListing([a, { ...b, links: { homes: URL1 } }], { ...none, property: homesProperty(URL1) })?.listing.address, b.address);
});

test("keeps a link the agent typed", () => {
  const hidden = homesProperty("https://www.homes.com/property/unlisted-address/67c0cjz312jt7/")!;
  const real = homesProperty(URL1)!;
  assert.equal(betterHomesLink(undefined, hidden), hidden.url);
  assert.equal(betterHomesLink(hidden.url, real), real.url);
  assert.equal(betterHomesLink(real.url, hidden), null);
  assert.equal(betterHomesLink("https://www.homes.com/property/other-home/aaaaaaaa1/", real), null);
});
