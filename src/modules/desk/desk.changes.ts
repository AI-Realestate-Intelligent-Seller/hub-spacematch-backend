// What an "Edited details" entry in a lead's history changed: field, before, after.
import type { FieldChange, LeadData } from "./desk.model.js";

const FIELDS = {
  name: "Name", source: "Source", leadType: "Lead type", phone: "Phone", email: "Email", language: "Language",
  rating: "Priority", notes: "Notes", rawText: "Original message",
} as const;
const DETAILS: Record<string, string> = {
  address: "Property address", propertyType: "Property type", bedsBaths: "Beds and baths", condition: "Condition", occupancy: "Occupancy",
  priceInMind: "Price in mind", whySelling: "Why selling or renting out", listedNow: "Listed with another agent?", areas: "Areas of interest",
  budget: "Budget", mustHaves: "Must-haves", financing: "Financing", lender: "Lender", mustSellFirst: "Needs to sell first?",
  timeline: "Timeline", otherAgent: "Working with another agent?",
};
const MAX = 600; // long notes are cut so 60 history entries stay small

/** Empty and missing are the same; "" in a change means the field was blank. */
export function leadChanges(before: LeadData, after: LeadData): FieldChange[] {
  const changes: FieldChange[] = [];
  const compare = (field: string, a?: string, b?: string) => {
    const from = a?.trim() ?? "";
    const to = b?.trim() ?? "";
    if (from !== to) changes.push({ field, from: from.slice(0, MAX), to: to.slice(0, MAX) });
  };
  for (const [key, label] of Object.entries(FIELDS)) compare(label, before[key as keyof typeof FIELDS], after[key as keyof typeof FIELDS]);
  for (const key of new Set([...Object.keys(DETAILS), ...Object.keys(before.details), ...Object.keys(after.details)])) {
    compare(DETAILS[key] ?? key, before.details[key], after.details[key]);
  }
  return changes;
}
