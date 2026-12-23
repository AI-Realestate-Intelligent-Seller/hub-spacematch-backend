// Reads advertised units out of a building's availability page (was convex/rentalInventoryParser.ts).
// Anything unexpected throws: a failed read keeps the last good units instead of showing a guess.
import { MAX_UNITS } from "./rental-inventory.defs.js";
import type { RentalUnit } from "./rental-inventory.model.js";

export function dateFromLeasingPage(value: string): string {
  if (/^(available now|now|immediate(?:ly)?)$/i.test(value.trim())) return "now";
  const parts = /^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/.exec(value.trim());
  if (!parts) throw new Error("Unrecognized availability date");
  const iso = `${parts[3]}-${parts[1]!.padStart(2, "0")}-${parts[2]!.padStart(2, "0")}`;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    throw new Error("Invalid availability date");
  }
  return iso;
}

// NEMA's official full availability page embeds a row per advertised unit,
// not starting-at floor-plan pricing. Its "fully leased" copy is also present
// in non-empty markup (for client-side filters), so zero rows alone are NOT
// evidence of zero availability.
export function parseNema(html: string): RentalUnit[] {
  const units: RentalUnit[] = [];
  const seen = new Set<string>();
  for (const [tag] of html.matchAll(/<div\s+[^>]*>/gi)) {
    if (!/\bclass\s*=\s*["'][^"']*(?<![\w-])availabilities-list__item(?![\w-])/.test(tag)) continue;
    const attrs: Record<string, string> = {};
    for (const [, key, double, single] of tag.matchAll(/\bdata-([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[key!] = (double ?? single ?? "").trim();
    }
    const unit = attrs.unit ?? "";
    const rent = attrs.rent ?? "";
    const beds = attrs["unit-beds"] ?? "";
    const baths = attrs["unit-bath"] ?? "";
    if (!/^[a-z\d][a-z\d .-]{0,30}$/i.test(unit) || seen.has(unit) ||
        !/^\d{1,6}(\.\d{1,2})?$/.test(rent) || Number(rent) <= 0 ||
        !/^\d{1,2}$/.test(beds) || !/^\d{1,2}(\.5|\.0)?$/.test(baths)) {
      throw new Error("Unrecognized unit details");
    }
    const floorPlan = (attrs.floorplan ?? "").replace(/&amp;/g, "&");
    const sqft = Number(attrs.sqft);
    seen.add(unit);
    units.push({
      unit,
      rent: Number(rent),
      beds: Number(beds),
      baths: Number(baths),
      ...(floorPlan && { floorPlan: floorPlan.slice(0, 70) }),
      ...(Number.isInteger(sqft) && sqft > 0 && sqft < 50_000 && { sqft }),
      availableOn: dateFromLeasingPage(attrs.availability ?? ""),
    });
    if (units.length > MAX_UNITS) throw new Error("Too many rows to verify");
  }
  if (!units.length) throw new Error("No verifiable unit rows returned");
  return units;
}
