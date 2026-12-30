// Hand-deliver cards for the homes nearest a listing: which homes get one, and in what order to walk them.
// Pure (tested): no network, no database.
import { homeTypeOf, marketKey, ownerKind, ownerOccupied, type Parcel } from "../seller-lists/seller-list.rank.js";

export type Point = { lat: number; lng: number };
export type NearParcel = Point & { pin: string; cls: string };
export type NearHome = Parcel & Point;

export function miles(a: Point, b: Point): number {
  const rad = (n: number) => (n * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

/** The unit in "1960 N Lincoln Park W #2103". */
export const hasUnit = (address: string) => /#\s*\w|\b(unit|apt|apartment|suite|ste)\b/i.test(address.split(",")[0]!) || /^\s*(#|unit|apt)\s*\w/i.test(address.split(",")[1] ?? "");

/**
 * The nearest homes whose owner lives there: a person or a trust, one card per owner. `homes` come nearest first.
 * `skip` = street keys of the listing itself and of homes on the market in the Hub. A condo building shares one street
 * key, so units are only skipped by owner.
 */
export function pickHomes(homes: NearHome[], a: { count: number; condos: boolean; skip: Set<string> }): NearHome[] {
  const owners = new Set<string>();
  const out: NearHome[] = [];
  for (const h of homes) {
    if (out.length >= a.count) break;
    const type = homeTypeOf(h.cls);
    if (!type || (type === "condo" && !a.condos)) continue;
    if (type === "house" && a.skip.has(marketKey(h.propAddress, h.propZip))) continue;
    if (/\bAN ILLINOIS\b/i.test(h.ownerName)) continue; // "LOT 2142 AN ILLINOIS": a company whose "LLC" was cut off
    if (["none", "company"].includes(ownerKind(h.ownerName)) || !ownerOccupied(h)) continue;
    const owner = `${h.ownerName}|${h.mailAddress}`.toUpperCase().replace(/\s+/g, " ").trim();
    if (owners.has(owner)) continue;
    owners.add(owner);
    out.push(h);
  }
  return out;
}

/** Walking order: always the nearest next home, then uncross the route. Units in one building stay together. */
export function walkingOrder<T extends Point & { propAddress: string }>(homes: T[], start: Point): { route: T[]; miles: number } {
  // One stop per spot, so a building's units are never split up.
  const spots = new Map<string, T[]>();
  for (const h of homes) spots.set(`${h.lat},${h.lng}`, [...(spots.get(`${h.lat},${h.lng}`) ?? []), h]);
  const left = [...spots.values()].map(units => units.sort((a, b) => a.propAddress.localeCompare(b.propAddress, "en", { numeric: true })));
  const route: T[][] = [];
  let at = start;
  while (left.length) {
    let best = 0;
    left.forEach((s, i) => { if (miles(at, s[0]!) < miles(at, left[best]![0]!)) best = i; });
    const [next] = left.splice(best, 1);
    route.push(next!);
    at = next![0]!;
  }
  const d = (i: number, j: number) => miles(route[i]![0]!, route[j]![0]!);
  for (let pass = 0, better = true; better && pass < 30; pass++) {
    better = false;
    for (let i = 0; i < route.length - 2; i++)
      for (let k = i + 2; k < route.length - 1; k++)
        if (d(i, k) + d(i + 1, k + 1) < d(i, i + 1) + d(k, k + 1) - 1e-9) {
          route.splice(i + 1, k - i, ...route.slice(i + 1, k + 1).reverse());
          better = true;
        }
  }
  let total = route.length ? miles(start, route[0]![0]!) : 0;
  for (let i = 1; i < route.length; i++) total += d(i - 1, i);
  return { route: route.flat(), miles: Math.round(total * 10) / 10 };
}
