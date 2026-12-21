import { badRequest } from "../../utils/http-error.js";

const areas = ["Chicago South Side", "Chicago East Side", "Chicago West Side", "Chicago North Side", "South suburbs", "West suburbs", "Anywhere in Chicagoland"];
const field = (id: string, label: string, options: string[], single = false) => ({ id, label, options, single });
export const buyBoxes = {
  Residential: [
    field("area", "Where do you buy?", areas),
    field("price", "Price range", ["Under $100K", "$100K–$200K", "$200K–$300K", "$300K–$500K", "$500K+"]),
    field("style", "Style of home", ["Single-family", "Bungalow", "Ranch", "Two-story", "Townhome", "Condo", "2–4 unit", "5+ unit"]),
    field("beds", "Bedrooms", ["1+", "2+", "3+", "4+", "5+"], true),
    field("baths", "Bathrooms", ["1+", "1.5+", "2+", "3+"], true),
    field("strategy", "Investment strategy", ["Fix and flip", "Buy and hold", "BRRRR", "Wholetail"]),
    field("funds", "Funding", ["All cash", "Hard money", "Private money", "Still lining it up"]),
  ],
  Commercial: [
    field("area", "Where do you buy?", areas),
    field("ptype", "Property type", ["Retail", "Mixed-use", "Office", "Industrial / warehouse", "Multifamily 5+", "Land", "Special use", "Business + real estate"]),
    field("price", "Price range", ["Under $500K", "$500K–$1M", "$1M–$3M", "$3M–$10M", "$10M+"]),
    field("size", "Building size", ["Under 5,000 sf", "5,000–20,000 sf", "20,000–50,000 sf", "50,000+ sf"]),
    field("occupancy", "Occupancy", ["Vacant", "Partly leased", "Fully leased", "Owner-user"]),
    field("strategy", "Investment strategy", ["Value-add", "Stable income", "Owner-occupy", "Redevelop"]),
    field("funds", "Funding", ["All cash", "SBA 504 / 7(a)", "Bank loan", "Private money", "1031 exchange"]),
  ],
};

export function validateBuyBox(answers: Record<string, string>) {
  const mode = answers.buyerType;
  if (mode !== "Residential" && mode !== "Commercial") throw badRequest("Select a buyer list.");
  const fields = buyBoxes[mode];
  for (const id of new Set(Object.values(buyBoxes).flat().map(f => f.id))) {
    if (!answers[id]) continue;
    const field = fields.find(f => f.id === id);
    const values = answers[id].split(", ");
    if (!field || (field.single && values.length > 1) || values.some(v => !field.options.includes(v))) {
      throw badRequest("Choose valid options for your buyer list.");
    }
  }
}
