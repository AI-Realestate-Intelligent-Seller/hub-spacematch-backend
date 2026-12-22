import { readFile } from "node:fs/promises";
import { esc } from "../../integrations/email/layout.js";
import { SITE_LABEL } from "../property-intelligence/portals/portal.types.js";
import { approvedResearch, PUBLIC_RECORDS, researchCounty } from "../property-intelligence/review.js";
import type { CmaComparableRow, CmaReportRow } from "./cma-builder.model.js";
import { ADJUSTMENT_CATEGORIES, isLease, reportStyleOf, reportTypeOf } from "./cma-builder.types.js";
import { renderLeaseHtml } from "./report-lease.js";
import { DISCLAIMER, finalValue, type ListingInfo, recommendedRange } from "./cma-builder.view.js";
import { providerById } from "./providers/index.js";
import { savedComparableDetails } from "./comparable-details.js";
import { mapPoint, streetMap, tiledStreetMap, type ReportMapPoint } from "./report-map.js";
import { canShareComparablePhotos, comparablePhotoKey, type ReportAgent } from "./report-images.js";
import { factDifferences, instructionLine, isAttachedHome, issueAllowances, listingState, marketTrend, remarksHeadline, settingSentences, splitFeature } from "./report-checks.js";
import { estimatesChapter, factsChapter, hBars, historyChapter, locationChapter, marketChapter, photosChapter, PORTAL_CSS } from "./report-portals.js";

export const money = (n?: number | null) => n == null ? "–" : `$${Math.round(n).toLocaleString("en-US")}`;
export const num = (n?: number | null) => n == null ? "–" : n.toLocaleString("en-US", { maximumFractionDigits: 1 });
const year = (n?: number | null) => n == null ? "–" : String(Math.round(n));
export const date = (d?: string | Date | null) => d ? new Date(d).toLocaleDateString("en-US", { timeZone: "UTC", month: "2-digit", day: "2-digit", year: "numeric" }) : "–";
export const display = (s?: string | number | null) => s == null || s === "" ? "–" : esc(String(s));
export const para = (text?: string | null) => text ? text.split(/\n{2,}/).map(p => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("") : "";
export const TYPE: Record<string, string> = { single_family: "Single-family", townhome: "Townhome", condo: "Condo", multi_2_4: "2–4 unit", land: "Land", other: "Other" };
const STATUS: Record<string, string> = { active: "Active", pending: "Pending", sold: "Sold" };
export const BRAND = "SpaceMatch Inc. · A team of Real Broker, LLC";

const ASSETS = {
  mada: new URL("../../../cma-export/template/fonts/Mada-Regular.ttf", import.meta.url),
  playfair: new URL("../../../cma-export/template/fonts/Playfair-Regular.ttf", import.meta.url),
  light: new URL("../../../cma-export/template/brand-light.png", import.meta.url),
  dark: new URL("../../../cma-export/template/brand-dark.png", import.meta.url),
};
type Asset = keyof typeof ASSETS;
let assets: Promise<Record<Asset, string>> | undefined;
export function reportAssets() {
  assets ??= Promise.all((Object.keys(ASSETS) as Asset[]).map(async key => {
    const mime = key === "light" || key === "dark" ? "image/png" : "font/ttf";
    return [key, `data:${mime};base64,${(await readFile(ASSETS[key])).toString("base64")}`] as const;
  })).then(entries => Object.fromEntries(entries) as Record<Asset, string>);
  return assets;
}

export function table(headers: string[], rows: string[][], className = "") {
  return `<table class="${className}"><thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.map(cells => `<tr>${cells.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}
export const block = (title: string, body: string) => `<div class="block"><h3>${esc(title)}</h3>${body}</div>`;
const pairs = (low: string, high: string, label: string) => `<div class="price-pair"><div><b>${low}</b><div>Market value range</div></div><div><b>${high}</b><div>${label}</div></div></div>`;
const batches = <T,>(rows: T[], size: number) => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
const position = (batch: unknown[], start: number) => batch.map((_, index) => start + index + 1).join(", ");
const signed = (n: number) => n === 0 ? "0" : `${n > 0 ? "+" : "−"}${money(Math.abs(n))}`;

/** Uses a shared scale so distance and direction remain meaningful on the fallback plot. */
function schematic(points: ReportMapPoint[]) {
  if (!points.length) return "";
  const subject = points[0]!;
  const cos = Math.cos(subject.lat * Math.PI / 180);
  const offsets = points.map(p => ({ ...p, x: (p.lng - subject.lng) * cos, y: subject.lat - p.lat }));
  const allX = offsets.map(p => p.x);
  const allY = offsets.map(p => p.y);
  const xMid = (Math.max(...allX) + Math.min(...allX)) / 2;
  const yMid = (Math.max(...allY) + Math.min(...allY)) / 2;
  const scale = Math.min(412 / Math.max(.002, Math.max(...allX) - Math.min(...allX)), 242 / Math.max(.002, Math.max(...allY) - Math.min(...allY)));
  const groups = new Map<string, { x: number; y: number; labels: string[] }>();
  for (const p of offsets) {
    const x = 238.5 + (p.x - xMid) * scale;
    const y = 156.5 + (p.y - yMid) * scale;
    const key = `${Math.round(x / 22)},${Math.round(y / 22)}`;
    const group = groups.get(key);
    if (group) group.labels.push(p.label);
    else groups.set(key, { x, y, labels: [p.label] });
  }
  return `<svg class="cover-media" viewBox="0 0 477 313" role="img" aria-label="Approximate positions of subject and comparable sales">
    <rect width="477" height="313" fill="#eeeae2"/><path d="M0 156.5H477M238.5 0V313" stroke="#fff"/>
    <text x="435" y="24" font-size="12" fill="#3a3733">N ↑</text>
    ${[...groups.values()].map(({ x, y, labels }) => {
      const text = labels.join(" · ");
      const width = Math.max(22, text.length * 6 + 10);
      const markerX = Math.max(width / 2 + 2, Math.min(475 - width / 2, x));
      return `<g transform="translate(${markerX},${y})"><rect x="${-width / 2}" y="-11" width="${width}" height="22" stroke="white" fill="${labels.includes("S") ? "#0b0b0b" : "#9c7433"}"/><text y="4" text-anchor="middle" fill="#fff" font-size="10">${text}</text></g>`;
    }).join("")}</svg>`;
}

export async function renderReportHtml(opts: { report: CmaReportRow; comps: CmaComparableRow[]; listing: ListingInfo; audience: "agent" | "seller"; preview?: boolean; images?: Record<string, string>; agent?: ReportAgent | null }): Promise<string> {
  // A lease analysis (monthly rent) has its own wording and tables.
  if (isLease(opts.report.content)) return renderLeaseHtml(opts);
  const { report: r, audience, agent, listing } = opts;
  const fonts = await reportAssets();
  const a = r.analysis;
  const { content, subject } = r;
  const showSources = content.showSources === true;
  const sections = content.sections ?? { overview: true, comparables: true, market: false, adjustments: true, recommendations: true };
  const range = recommendedRange(r);
  const rangeText = range ? (range.low % 1000 === 0 && range.high % 1000 === 0
    ? `${money(range.low / 1000)}–${num(range.high / 1000)}K`
    : `${money(range.low)}–${money(range.high)}`) : "–";
  const asking = r.askingPriceCents == null ? (listing.priceCents == null ? subject.askingPrice ?? null : listing.priceCents / 100) : r.askingPriceCents / 100;
  const launchPrice = content.recommendedListPrice ?? asking;
  const launch = money(launchPrice);
  // A Hub listing still being prepared, and not for sale on the websites, has a planned price, not a current one.
  const marketState = listingState(content.portals?.pages ?? []);
  const planned = /^(preparing|coming soon)$/i.test(listing.status ?? "") && marketState !== "on_market";
  const launchLabel = content.recommendedListPrice != null ? "Recommended list price" : planned ? "Planned list price" : "Current list price";
  const askingLabel = planned ? "Planned list price" : "Property list price";
  // Buyer offer review: the same evidence, read from the buyer's side (opening, suggested and walk-away offers).
  const buyer = reportTypeOf(content) === "buyer";
  // Numbers only: no agent bio, team or marketing chapters.
  const full = reportStyleOf(content) === "full";
  const offerPrice = content.recommendedListPrice ?? finalValue(r) ?? null;
  const offer = money(offerPrice);
  const coverHigh = buyer ? offer : launch;
  const coverLabel = buyer ? (content.recommendedListPrice != null ? "Suggested offer" : "Estimated value") : launchLabel;
  const selected = opts.comps.filter(c => c.selected);
  const sold = selected.filter(c => c.status === "sold" && c.soldPrice != null && c.soldPrice > 0);
  const competition = opts.comps.filter(c => c.status === "active" || c.status === "pending");
  const sources = new Set<string>();
  const scores = new Map(a?.scores.map(row => [row.id, row]) ?? []);
  const weightTotal = sold.reduce((sum, c) => sum + Math.max(scores.get(c.id)?.similarity ?? 0, 5), 0);
  const weight = (c: CmaComparableRow) => a?.status === "ok" && scores.has(c.id) && weightTotal ? `${num(Math.max(scores.get(c.id)!.similarity, 5) / weightTotal * 100)}%` : "–";
  const showAddress = (c: CmaComparableRow) => audience === "agent" || content.showCompAddressesToSeller !== false && (c.source === "manual" || c.source === "csv" || c.source === PUBLIC_RECORDS || providerCanShare(c.source));
  const addr = (c: CmaComparableRow, i: number) => showAddress(c) ? esc(c.address) : `Comparable ${i + 1}`;
  const reference = (c: CmaComparableRow) => showSources && showAddress(c) && c.sourceRecordId && c.source !== PUBLIC_RECORDS ? `<br><span class="small">${esc(c.sourceRecordId)}</span>` : "";
  const images = opts.images ?? {};
  const showPhotos = audience === "agent" || content.showPortalPhotos !== false;
  const research = approvedResearch(content, subject);
  const researchFacts = research?.facts ?? [];
  const county = researchCounty(content.research);
  const portals = content.portals;
  const pages = portals?.pages.filter(p => p.ok) ?? [];
  const countyFacts = Object.values(content.research?.facts ?? {}) as { label: string; value: string | number | boolean; unit?: string }[];
  const formFeature = (name: string) => subject.features?.find(f => f.toLowerCase().startsWith(`${name.toLowerCase()}:`))?.split(":").slice(1).join(":").trim() || undefined;
  /** The first website that has this fact (pages are in Zillow, Redfin, Realtor.com order). */
  const pageFact = (key: "basement" | "stories" | "parcel") => {
    const page = pages.find(p => p.facts[key] != null && p.facts[key] !== "" && !(key === "basement" && /^none$/i.test(String(p.facts[key]))));
    return page ? { value: key === "stories" ? num(page.facts.stories) : String(page.facts[key]), source: SITE_LABEL[page.site] } : undefined;
  };
  const preparer = r.publishedByName ?? r.reviewedByName ?? r.requestedByName;
  const street = subject.street || subject.address.split(",")[0] || subject.address;
  const location = [subject.city, [subject.state, subject.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const agentName = agent?.name || listing.agentName;
  const phone = agent?.phone ?? "";
  const footerPhone = phone.replace(/[^+\d(). -]/g, "");
  const contact = [agent?.title ? `${agent.title} · SpaceMatch Inc.` : "SpaceMatch Inc.", agent?.licenseNo ? `License ${agent.licenseNo}` : null, phone, listing.agentEmail, content.agentOfficeAddress].filter(Boolean).map(line => esc(String(line))).join("<br>");
  const chapter = (kicker: string, title: string, body: string) => `<section class="sheet"><img class="brand" src="${fonts.light}" alt="SpaceMatch and Real Broker"><div class="eyebrow">${esc(kicker)}</div><h2>${esc(title)}</h2><div class="accent"></div>${body}<div class="screen-footer">${esc(BRAND)}</div></section>`;
  const coverPhoto = showPhotos ? portals?.photos.map(photo => images[photo.key]).find(Boolean) : undefined;
  const researchCoord = (key: string) => researchFacts.find(f => f.label === key)?.value;
  const subjectPoint = mapPoint(subject.lat, subject.lng, "S") ??
    mapPoint(researchCoord("County parcel centroid latitude"), researchCoord("County parcel centroid longitude"), "S") ??
    mapPoint(researchCoord("County parcel location latitude"), researchCoord("County parcel location longitude"), "S") ??
    mapPoint(researchCoord("Census street-range latitude"), researchCoord("Census street-range longitude"), "S") ??
    pages.map(p => mapPoint(p.facts.lat, p.facts.lng, "S")).find(p => p != null);
  const mapPoints = subjectPoint ? [subjectPoint, ...sold.slice(0, 24).flatMap((c, i) => {
    const point = sections.comparables && showAddress(c) ? mapPoint(c.lat, c.lng, String(i + 1)) : null;
    return point ? [point] : [];
  })] : [];
  const tiledMap = await tiledStreetMap(mapPoints);
  const streetImage = tiledMap ? null : await streetMap(mapPoints);
  const map = !tiledMap && !streetImage && mapPoints.length > 1 ? schematic(mapPoints) : "";
  const coverMedia = tiledMap ?? (streetImage ? `<img class="cover-media" src="${esc(streetImage)}" alt="Street map showing the subject and available comparable sales">`
    : map || (coverPhoto ? `<img class="cover-media" src="${esc(coverPhoto)}" alt="Subject property">`
      : schematic(mapPoints) || '<div class="cover-media media-empty">Location map and property photograph unavailable</div>'));
  const mediaCaption = tiledMap || streetImage ? "S = subject. Numbered pins show selected sales with available coordinates. Locations are approximate."
    : map || (subjectPoint && !coverPhoto) ? "S = subject. Approximate locations. Street basemap unavailable."
      : coverPhoto ? "Subject property photograph." : "Property location and imagery were unavailable for this report.";
  const propertyFacts: [string, string, string][] = [
    ["Property", TYPE[subject.propertyType] ?? subject.propertyType, "CMA subject"],
    ["Year built", year(subject.yearBuilt), "CMA subject"],
    ["Bedrooms", num(subject.beds), "CMA subject"],
    ["Bathrooms", num(subject.baths), "CMA subject"],
    ["Living area", subject.sqft == null ? "–" : `${num(subject.sqft)} sq ft`, "CMA subject"],
    ["Basement", formFeature("Basement") ?? researchFacts.find(f => f.label === "Basement")?.value?.toString() ?? pageFact("basement")?.value ?? "–",
      formFeature("Basement") ? "CMA subject" : researchFacts.some(f => f.label === "Basement") ? county.provider : pageFact("basement")?.source ?? "CMA subject"],
    ["Parking", subject.garageSpaces == null ? formFeature("Garage") ?? "–" : `${num(subject.garageSpaces)} garage spaces`, "CMA subject"],
    ["Condition", subject.condition ?? "–", "CMA subject"],
    ["PIN", researchFacts.find(f => f.label === "Property PIN")?.value?.toString() ?? pageFact("parcel")?.value ?? "–",
      researchFacts.some(f => f.label === "Property PIN") ? county.provider : pageFact("parcel")?.source ?? county.provider],
  ];
  if (subject.lotSqft != null) propertyFacts.push(["Lot area", `${num(subject.lotSqft)} sq ft`, "CMA subject"]);
  if (subject.mlsNumber) propertyFacts.push([marketState === "off_market" ? "Last MLS ID" : "MLS ID", subject.mlsNumber, "CMA subject"]);
  const hoa = pages.find(p => p.facts.hoaMonthly != null);
  if (hoa) propertyFacts.push(["Monthly association fee", money(hoa.facts.hoaMonthly), SITE_LABEL[hoa.site]]);
  // Differences from every website and the county record (approved or not), shown under the working fact.
  const differences = factDifferences(subject, pages, countyFacts);
  const stories = pageFact("stories");
  if (stories) propertyFacts.push(["Stories", stories.value, stories.source]);
  const district = researchFacts.filter(f => /school district/i.test(f.label));
  const schools = [...new Map(pages.flatMap(page => page.schools.map(s => [s.name.toLowerCase(), { ...s, site: page.site }] as const))).values()];
  const compImage = (c: CmaComparableRow) => {
    if (audience === "seller" && !canShareComparablePhotos(r)) return undefined;
    const key = comparablePhotoKey(r, c);
    return key ? images[key] : undefined;
  };

  sold.concat(competition).forEach(c => sources.add(c.source === PUBLIC_RECORDS ? `${county.name} public records` : c.source === "manual" ? "Agent-entered comparables" : c.source === "csv" ? "Agent-imported comparable CSV" : SITE_LABEL[c.source as keyof typeof SITE_LABEL] ?? c.source));
  pages.forEach(p => sources.add(`${SITE_LABEL[p.site]} listing page, retrieved ${date(p.fetchedAt)}`));
  if (research) sources.add(`${research.county.provider}, collected ${date(research.collectedAt)}`);

  const adjusted = sold.flatMap(c => {
    const value = scores.get(c.id)?.adjustedValue;
    return value == null ? [] : [value];
  });
  const indication = a?.estimatedValue;
  const valueNarrative = indication == null
    ? para(a?.insufficientReason ?? "A weighted indication requires enough selected closed sales with known closing prices.")
    : `<p>The selected sales indicate ${money(indication)} after adjustments. The calculation multiplies each adjusted value by its reconciliation weight, then adds the results. Sales that more closely match the subject receive more weight. The indication is rounded to the nearest $1,000.</p>
      ${adjusted.length ? `<p>Adjusted indications run from ${money(Math.min(...adjusted))} to ${money(Math.max(...adjusted))}. ${range?.fromAgent ? "The displayed range is the agent’s recommendation." : "The indicated range summarizes the adjusted sales."}</p>` : ""}
      ${r.override ? `<p>The agent’s stated market value is ${money(finalValue(r))}. The weighted indication above shows the underlying calculation.</p>` : ""}`;
  const activePrices = competition.filter(c => c.status === "active").flatMap(c => {
    const price = c.listPrice ?? c.originalListPrice;
    return price == null ? [] : [price];
  });
  const recentPrices = opts.comps.filter(c => c.status === "sold" && !c.selected && c.soldPrice != null).map(c => c.soldPrice!);
  const priceSpan = (prices: number[]) => prices.length === 1 ? money(prices[0]) : `${money(Math.min(...prices))} to ${money(Math.max(...prices))}`;
  const streetKey = (address: string) => address.split(",")[0]?.toLowerCase().replace(/^\s*\d+\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();
  const sameStreetPrices = opts.comps.filter(c => c.status === "sold" && showAddress(c) && c.soldPrice != null && streetKey(c.address) === streetKey(street)).map(c => c.soldPrice!);
  const sameStreetRange = new Set(sameStreetPrices).size > 1;
  const competitionText = `<p>${activePrices.length ? `Active asking prices run ${activePrices.length === 1 ? "at" : "from"} ${priceSpan(activePrices)}. These listings are alternatives buyers can see today.` : "The collected active listings provide no usable asking-price benchmark."}
    ${recentPrices.length ? `Additional collected closes sold for ${priceSpan(recentPrices)}. Closed prices show what buyers paid.` : "The selected closed sales provide the price evidence for the estimate."}
    ${asking != null ? (buyer ? `The asking price is ${money(asking)}.` : `The subject’s ${planned ? "planned " : ""}list price is ${money(asking)}.`) : ""}</p>${sameStreetRange ? `<p>Collected sales on the subject’s street closed from ${priceSpan(sameStreetPrices)}. The spread is a reason to check condition, size and sale terms before comparing any one close to the subject.</p>` : ""}<p>${buyer ? "Check new listings and price changes right before you write the offer." : "Refresh active listings immediately before launch."}</p>`;
  const lowerPrice = range?.low != null ? money(range.low) : "–";
  const upperPrice = range?.high != null ? money(range.high) : "–";
  const launchContext = content.recommendedListPrice != null ? "Use the agent’s recommended launch price." : asking != null
    ? `Use the ${planned ? "planned" : "current"} list price as the baseline for review.` : "Confirm a list price with the agent.";
  const outsideRange = launchPrice != null && range ? launchPrice > range.high
    ? `<p>The ${esc(launchLabel.toLowerCase())} of ${money(launchPrice)} is above the top of the value range (${money(range.high)}). Expect fewer showings unless the home offers more than the comparable sales.</p>`
    : launchPrice < range.low ? `<p>The ${esc(launchLabel.toLowerCase())} of ${money(launchPrice)} is below the value range (${money(range.low)}).</p>` : "" : "";
  const attached = isAttachedHome(subject, pages, countyFacts);
  const flood = countyFacts.find(f => /flood hazard/i.test(f.label))?.value ?? pages.find(p => p.floodZone)?.floodZone;
  const houseNotes = `${flood != null ? `<p><strong>Flood zone.</strong> ${flood === "No" || flood === false ? "The county does not map the parcel in a FEMA special flood hazard area." : `Flood information on record: ${esc(String(flood))}. Confirm insurance requirements with the buyer's lender.`}</p>` : ""}<p><strong>Inspections.</strong> Buyers will price in the age of the roof, mechanicals and any unfinished areas. ${buyer ? "Ask the seller for the dates of recent work, and book an inspection." : "Gather receipts for recent work before launch."}</p><p class="small">Verify school assignment directly with the district.</p>`;
  const setting = settingSentences(pages.find(p => p.description)?.description);
  const buyerNotes = attached ? `<p><strong>Financing eligibility.</strong> Confirm whether the property or association qualifies for buyers using FHA financing. Eligibility can affect which buyers can make an offer.</p><p><strong>Rental restrictions.</strong> Confirm any rental cap, waiting list or other restriction with the association. These rules can affect investors and buyers who expect to rent the home later.</p><p class="small">Verify school assignment directly with the district.</p>` : "";
  const profiles = batches(sold, 2).map((batch, index) => chapter(`Comparable sales ${position(batch, index * 2)}`, "The homes behind the grid.", batch.map((c, i) => {
    const photo = compImage(c);
    const verified = savedComparableDetails(r, c);
    const features = [...new Set([...(c.features ?? []), ...(verified?.features ?? [])])];
    const n = index * 2 + i;
    const details = showAddress(c) && (audience === "agent" || c.source === "manual" || c.source === PUBLIC_RECORDS);
    const dom = c.daysOnMarket ?? verified?.daysOnMarket;
    const listPrice = c.listPrice ?? verified?.listPrice;
    // A one-line condition headline, as the sample shows for every sale (the street address is not in it).
    const headline = remarksHeadline(verified?.description?.replace(/\b\d+\s+[NSEW]?\.?\s*[A-Z][a-z]+\s+(St|Ave|Rd|Dr|Blvd|Ct|Ln|Pl|Way|Trl)\b\.?/g, "this home"));
    return `<article class="profile"><div class="two-columns"><div>${photo ? `<img class="comp-photo" src="${esc(photo)}" alt="Comparable property">` : '<div class="comp-photo media-empty">Photograph unavailable</div>'}</div>
    <div><h3>${addr(c, n)}</h3><p>${money(c.soldPrice)} · ${date(c.soldDate)}<br>${num(c.beds)} beds · ${num(c.baths)} baths · ${num(c.sqft)} sq ft<br>${num(dom)} days on market${c.condition ? `<br>${esc(c.condition)}` : ""}</p></div></div>
    ${reference(c) ? `<p class="small">Listing reference ${display(c.sourceRecordId)}</p>` : ""}
    <p>${[headline ? `Listing remarks: “${esc(headline)}”` : "", c.condition ? `Reported condition: ${esc(c.condition)}.` : "", (details || verified) && features.length ? `Reported features include ${esc(features.join(", "))}.` : "",
      dom != null ? `The sale followed ${num(dom)} ${verified?.daysOnMarket === dom ? "days from listing to pending" : "days on market"}.` : "",
      listPrice != null && c.soldPrice != null ? `It closed ${c.soldPrice === listPrice ? "at the list price" : `${money(Math.abs(c.soldPrice - listPrice))} ${c.soldPrice > listPrice ? "above" : "below"} list price`}.` : "",
    ].filter(Boolean).join(" ") || "Additional property details were unavailable."}</p>${showSources && verified ? `<p class="small">Listing details verified against the recorded sale · ${esc(SITE_LABEL[verified.site])} · ${date(verified.fetchedAt)}.</p>` : ""}${audience === "agent" && showSources ? para(c.notes) + para(verified?.description) : ""}
    ${sections.adjustments ? `<p><strong>Adjustment rationale.</strong> ${c.adjustments.length ? c.adjustments.map(adj => `${signed(adj.amount)} · ${esc(adj.reason)}`).join(" · ") : "No adjustments were applied."}</p>` : ""}</article>`;
  }).join("")));
  const grids = batches(sold, 3).map((batch, index) => {
    const rows: string[][] = [["Closed sale", ...batch.map(c => money(c.soldPrice))]];
    for (const key of ADJUSTMENT_CATEGORIES) {
      const label = ({ renovation: "Renovations", lot: "Lot size" } as Record<string, string>)[key] ?? key[0]!.toUpperCase() + key.slice(1);
      if (batch.some(c => c.adjustments.some(adj => adj.category === key))) {
        rows.push([label, ...batch.map(c => signed(c.adjustments.filter(adj => adj.category === key).reduce((sum, adj) => sum + adj.amount, 0)))]);
      }
    }
    rows.push(["<strong>Adjusted indication</strong>", ...batch.map(c => `<strong>${money(scores.get(c.id)?.adjustedValue)}</strong>`)]);
    rows.push(["Reconciliation weight", ...batch.map(weight)]);
    return chapter(`Adjustment grid ${position(batch, index * 3)}`, "Adjusting to the subject.", table(["Item", ...batch.map((c, i) => addr(c, index * 3 + i))], rows, "grid-table") +
      block("How to read the adjustments", "<p>Start with the closed sale price. Add value when the subject has an advantage and subtract value when the comparable has an advantage. Zero means no adjustment was applied in that category.</p><p>The adjusted indication is the sale price plus all signed adjustments. Reconciliation weight shows how much that adjusted indication contributes to the final estimate.</p>") +
      batch.filter(c => c.adjustments.length > 0).map(c => `<p><strong>${addr(c, sold.indexOf(c))}</strong> · ${c.adjustments.map(adj => `${signed(adj.amount)} ${esc(adj.reason)}`).join(" · ")}</p>`).join(""));
  });

  const pctx = portals ? { portals, images, audience, showPhotos, showSources, value: finalValue(r), chapter } : null;
  const appendix: string[] = [];
  if (pctx && sections.overview) appendix.push(photosChapter(pctx), ...(showSources ? [factsChapter(pctx)] : []), historyChapter(pctx));
  if (research && sections.overview && (research.facts.length || research.sales.length || research.assessments.length)) {
    appendix.push(chapter("Supporting public records", "Property research.", [
      table(showSources ? ["Fact", "Value", "Source"] : ["Fact", "Value"], research.facts.map(f => [esc(f.label), `${esc(String(f.value))} ${esc(f.unit ?? "")}`, ...(showSources ? [esc(f.provider)] : [])])),
      research.sales.length ? block("Recorded sales", table(["Date", "Reported price", "Deed"], research.sales.map(s => [date(s.date), money(s.price), esc(s.deed)]))) : "",
      research.assessments.length ? block(research.county.valueLabel ?? "Assessed values", table(["Year", "Value", "Roll stage"], research.assessments.map(item => [String(item.year), money(item.value), esc(item.stage)]))) : "",
    ].join("")));
  }
  if (sections.market) {
    if (sold.length) {
      const prices = sold.map((c, i) => ({ label: showAddress(c) ? c.address : `Comparable ${i + 1}`, value: scores.get(c.id)?.adjustedValue ?? c.soldPrice ?? 0 })).filter(row => row.value > 0);
      const ppsf = sold.map((c, i) => ({ label: showAddress(c) ? c.address : `Comparable ${i + 1}`, value: scores.get(c.id)?.pricePerSqft ?? 0 })).filter(row => row.value > 0);
      for (const batch of batches(prices, 12)) {
        const marker = finalValue(r);
        appendix.push(chapter("Supporting market charts", "Adjusted price comparisons.", hBars(batch, marker == null ? null : { label: "Estimate", value: marker })));
      }
      for (const batch of batches(ppsf, 12)) appendix.push(chapter("Supporting market charts", "Sold price per square foot.", hBars(batch, null)));
    }
    if (pctx) {
      if (!sections.overview) appendix.push(historyChapter(pctx));
      if (showSources) appendix.push(estimatesChapter(pctx), marketChapter(pctx), locationChapter(pctx));
    }
  }
  const recent = opts.comps.filter(c => c.status === "sold" && !c.selected && showAddress(c)).sort((x, y) => (y.soldDate ?? "").localeCompare(x.soldDate ?? "")).slice(0, 6);
  const soldRows = sold.map((c, i) => [addr(c, i) + reference(c), date(c.soldDate), money(c.soldPrice), num(c.daysOnMarket ?? savedComparableDetails(r, c)?.daysOnMarket), ...(audience === "agent" ? [num(scores.get(c.id)?.similarity)] : [])]);
  const portalMarket = pages.filter(p => p.market.daysOnMarket != null || p.market.saleToListPct != null || p.market.avgDaysToPending != null);
  const marketContext = showSources && portalMarket.length ? block("Portal market context", portalMarket.map(p => {
    const items = [
      p.market.daysOnMarket != null ? `${num(p.market.daysOnMarket)} days on market` : "",
      p.market.avgDaysToPending != null ? `${num(p.market.avgDaysToPending)} days to pending` : "",
      p.market.saleToListPct != null ? `${num(p.market.saleToListPct)}% sale-to-list` : "",
    ].filter(Boolean);
    return `<p>${esc(SITE_LABEL[p.site])} area figures · ${items.join(" · ")}. Retrieved ${date(p.fetchedAt)}.</p>`;
  }).join("") + "<p>These figures describe the portal’s market area. The selected-sale statistics use only the CMA’s comparable records.</p>") : "";
  const trend = marketTrend(opts.comps.filter(c => !c.isFixture));
  const unit = (v: number) => trend?.basis === "price per sq ft" ? `${money(v)}/sq ft` : money(v);
  const trendText = trend ? `<p>${trend.direction === "flat" ? "Prices were flat" : trend.direction === "rising" ? "Prices were rising" : "Prices were falling"} across the ${num(trend.earlier.count + trend.later.count)} collected closed sales: the earlier ${num(trend.earlier.count)} (${date(trend.earlier.from)}–${date(trend.earlier.to)}) had a median of ${unit(trend.earlier.median)}, the later ${num(trend.later.count)} (${date(trend.later.from)}–${date(trend.later.to)}) ${unit(trend.later.median)} (${trend.changePct > 0 ? "+" : ""}${trend.changePct}%). No time adjustment is applied${trend.direction === "flat" ? "" : "; the most recent sales deserve the most weight"}.</p>` : "";
  // Sale and listing history for the facts page (county record + the websites' price history).
  const countySale = (content.research?.sales ?? []).filter(x => x.price && x.marketCandidate !== false).sort((x, y) => y.date.localeCompare(x.date))[0];
  const history = pages.flatMap(p => p.history.map(h => ({ ...h, site: p.site }))).sort((x, y) => y.date.localeCompare(x.date));
  const lastSold = history.find(h => /sold|closed/i.test(h.event) && h.price);
  const lastListing = history.find(h => !/sold|closed|rent/i.test(h.event));
  const saleHistory = countySale || lastSold || lastListing ? `<p>${[
    countySale ? `The county records a sale on ${date(countySale.date)} for ${money(countySale.price)}.` : lastSold ? `The last recorded sale was ${date(lastSold.date)} for ${money(lastSold.price)} (${esc(SITE_LABEL[lastSold.site])}).` : "",
    lastListing ? `Latest listing activity: ${esc(lastListing.event.replace(/\s*\(.*\)$/, ""))} on ${date(lastListing.date)}${lastListing.price ? ` at ${money(lastListing.price)}` : ""} (${esc(SITE_LABEL[lastListing.site])}).` : "",
  ].filter(Boolean).join(" ")}</p>` : "";
  // Next steps written from this CMA's data.
  const unverified = sold.filter(c => !savedComparableDetails(r, c) && (c.source === "zillow" || c.source === "redfin" || c.source === "realtor")).length;
  const steps = [
    ...Object.entries(differences).map(([label, d]) => `Confirm the ${esc(label.toLowerCase())}: the CMA uses ${esc(propertyFacts.find(f => f[0] === label)?.[1] ?? "–")}, while ${esc(d)}.`),
    unverified ? `Fetch selected details for ${num(unverified)} comparable${unverified === 1 ? "" : "s"} to add days on market, list price and condition.` : "",
    attached ? "Bring the association documents: FHA approval status, rental rules, monthly and special assessments." : "Gather receipts and dates for recent work (roof, mechanicals, windows, kitchen, baths).",
    marketState === "off_market" ? "The home isn't listed on any website yet: agree the launch date and photography first." : "",
    "Check the MLS for active and pending competition right before launch.",
  ].filter(Boolean);
  const buyerSteps = [
    ...Object.entries(differences).map(([label, d]) => `Ask about the ${esc(label.toLowerCase())}: the CMA uses ${esc(propertyFacts.find(f => f[0] === label)?.[1] ?? "–")}, while ${esc(d)}.`),
    "Confirm your pre-approval covers the suggested offer, plus room up to the walk-away price.",
    attached ? "Ask for the association documents: FHA approval status, rental rules, monthly and special assessments." : "Ask the seller for the dates of recent work (roof, mechanicals, windows, kitchen, baths).",
    "Book the inspection so it fits inside the contingency period.",
    "Check the MLS for new listings and price changes nearby right before writing.",
  ].filter(Boolean);
  // Upgrades (with the year the request form sends as "Item (2021)") and known issues with buyer-reaction allowances.
  const improvements = (subject.features ?? []).filter(f => !/^(basement|garage|hoa):/i.test(f)).map(splitFeature);
  const knownIssues = instructionLine(r.params.instructions, "Known issues");
  const otherUpgrades = instructionLine(r.params.instructions, "Other upgrades");
  const issues = issueAllowances(knownIssues);
  const issueTotal = issues.reduce((sum, x) => sum + (x.allowance ?? 0), 0);
  const conditionBody = (improvements.length
    ? "<p>The request reports these improvements. They are the agent’s facts, not inspection findings.</p>" + table(["Improvement", "Year"], improvements.map(u => [esc(u.item) + (u.notes ? `<br><span class="small">${esc(u.notes)}</span>` : ""), display(u.year)]))
    : "<p>No improvements were reported on the request.</p>")
    + (otherUpgrades ? `<p>Other upgrades: ${esc(otherUpgrades)}</p>` : "")
    + block("What buyers will price in", (issues.length
      ? `<p>The request lists these known issues. The amounts are buyer-reaction allowances against move-in-ready homes, not contractor bids.</p>${table(["Known issue", "Allowance"], issues.map(x => [esc(x.issue), x.allowance == null ? (x.label === "Other" ? "Confirm" : "Included above") : money(x.allowance)]))}${issueTotal ? `<p>Together about <strong>${money(issueTotal)}</strong> that buyers may deduct compared with a move-in-ready home. Fixing the cheaper items before photos can remove part of it.</p>` : ""}`
      : "<p>No known issues were reported on the request.</p>")
      + para(content.propertyObservations))
  ;
  const sourceNotes = showSources ? [...sources].map(s => `<li>${esc(s)}</li>`).join("") : "";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>CMA · ${esc(subject.address)}</title><style>
@font-face{font-family:Mada;src:url(${fonts.mada}) format("truetype");font-weight:400}
@font-face{font-family:Playfair;src:url(${fonts.playfair}) format("truetype")}
${REPORT_STYLE}
@media print {
@page {size:letter;margin:34pt 46.5pt 48pt;
  @bottom-left {content:"SPACEMATCH INC. · A TEAM OF REAL BROKER, LLC";font:7pt Mada;letter-spacing:.55pt;color:#3a3733;border-top:.5pt solid #c8c5bf;vertical-align:top;padding-top:3pt;margin-top:10pt}
  @bottom-right {content:"${footerPhone ? `${footerPhone} · ` : ""}" counter(page);font:7pt Mada;color:#3a3733;border-top:.5pt solid #c8c5bf;vertical-align:top;padding-top:4pt;margin-top:10pt}}
@page cover {margin:0;background:#0b0b0b;
  @bottom-left {content:none}
  @bottom-right {content:none}}
}
</style></head><body><main>
<section class="sheet cover"><img class="brand" src="${fonts.dark}" alt="SpaceMatch and Real Broker">
<div class="eyebrow">${buyer ? "Buyer offer review" : "Comparative market analysis"}</div><h1>${esc(street)}</h1><div class="accent"></div>
<p class="address">${display(location)}</p>${coverMedia}
<p class="caption">${mediaCaption}</p>
${pairs(rangeText, coverHigh, coverLabel)}
<div class="byline">${buyer ? `Prepared for ${esc(content.buyerName?.trim() || "the buyer")} · Offer review for ${esc(street)}` : `Prepared for the owners of ${esc(street)}`}<br>By ${esc(preparer)} · SpaceMatch Inc.</div>
<p class="caption">${new Date(r.publishedAt ?? r.updatedAt).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "long" })} · ${r.publishedAt ? (buyer ? "Offer review" : "Pricing review") : opts.preview ? "Draft preview" : "Draft"}<br>Comparative market analysis. Not an appraisal.</p>
${selected.some(c => c.isFixture) ? "<p>Automated test report. Contains fixture properties.</p>" : ""}
${r.override && audience === "agent" ? `<p>Agent override ${money(r.override.value)} · ${esc(r.override.reason)}</p>` : ""}
<div class="cover-footer">${esc(BRAND)}<span>${footerPhone ? `${footerPhone} · ` : ""}1</span></div></section>
${full ? chapter("A note from your agent", buyer ? "What this home is worth to you." : "Where your home fits.", (para(content.executiveSummary) || "<p>Agent summary unavailable.</p>") + block(agentName, `<p>${contact}</p>`))
  : chapter("Summary", buyer ? "The offer in brief." : "The value in brief.", (para(content.executiveSummary) || "<p>Agent summary unavailable.</p>") + `<p class="small">${esc(agentName)} · ${contact}</p>`)}
${!full ? "" : chapter("Your agent and team", agentName, `<div class="two-columns agent"><div>${agent?.portrait ? `<img class="portrait" src="${esc(agent.portrait)}" alt="Listing agent">` : '<div class="portrait media-empty">Agent photograph unavailable</div>'}<p>${contact}</p></div><div>${para(content.agentIntroduction?.trim() || agent?.bio)}</div></div>` + block(buyer ? "Pricing, offers and negotiation" : "Pricing, preparation and negotiation", para(content.agentServiceNote?.trim()) || (buyer
  ? "<p>Your agent reviews comparable sales and current competition, prepares your offer, and negotiates price, inspection and appraisal terms on your behalf.</p>"
  : "<p>Your agent reviews comparable sales and current competition, helps prioritize preparation before launch, and evaluates offers and terms as they come in.</p>")))}
${sections.overview ? chapter(showSources ? "Subject facts and sources" : "Subject facts", "Working subject facts.", table(["Item", "Working fact", ...(showSources ? ["Source"] : [])], propertyFacts.map(([label, field, source]) => [esc(label), display(field) + (differences[label] ? `<br><span class="small">${esc(differences[label])}</span>` : ""), ...(showSources ? [field === "–" ? "Unavailable" : esc(source)] : [])]), showSources ? "facts-table" : "") + block("The agent’s facts take precedence.", `<p>The working facts reflect the information saved for this CMA. County or portal figures may use different definitions or dates. Confirm any material differences before setting the price.</p>${Object.keys(differences).length ? `<p>The sources differ on ${esc(Object.keys(differences).map(k => k.toLowerCase()).join(", ").replace(/, ([^,]*)$/, " and $1"))}. The figures under each working fact show what the websites and the county record say.</p>` : ""}${marketState === "off_market" ? "<p>The home is not listed for sale on Zillow, Redfin or Realtor.com today. Their prices are estimates, not asking prices.</p>" : ""}${saleHistory}`)) : ""}
${sections.overview ? chapter("Agent-reported condition", "Updates and known issues.", conditionBody) : ""}
${sections.overview ? chapter("Location and assigned schools", "Setting and assigned schools.", `<p>${display(location)}</p>${setting ? `<p>From the listing: ${esc(setting)}</p>` : ""}${district.length ? block("Recorded school district boundaries", `<p>${district.map(f => `${esc(f.label)} · ${display(f.value)}`).join("<br>")}</p>`) : ""}${schools.length ? table(["Nearby school", "Grades", ...(showSources ? ["Source"] : [])], schools.map(s => [esc(s.name), display(s.grades), ...(showSources ? [esc(SITE_LABEL[s.site])] : [])])) + "<p class=\"small\">Confirm assigned schools with the district.</p>" : "<p>Assigned school names are unavailable.</p>"}` + block(attached ? "Two buyer-pool notes" : "Buyer notes", attached ? buyerNotes : houseNotes)) : ""}
${sections.comparables ? chapter("Closed-sale evidence", sold.length ? `${num(sold.length)} selected closed sales.` : "Closed sales.", sold.length ? table(["Address / MLS", "Closed", "Sold", "DOM", ...(audience === "agent" ? ["Match"] : [])], soldRows, "sales-table") + trendText + para(content.comparableNotes) : "<p>No closed sales were selected.</p>") + profiles.join("") : ""}
${sections.adjustments ? grids.join("") : ""}
${sections.adjustments || sections.overview ? chapter("Value conclusion", "Reconciling the evidence.", pairs(rangeText, coverHigh, coverLabel) +
  (sections.adjustments && sold.length ? table(["Comparison", "Adjusted", "Weight"], sold.map((c, i) => [addr(c, i), money(scores.get(c.id)?.adjustedValue), weight(c)]).concat([["<strong>Weighted indication</strong>", `<strong>${money(a?.estimatedValue)}</strong>`, ""]])) : "") +
  block("What the evidence indicates", valueNarrative + (buyer
    ? (asking != null ? `<p>Asking price: <strong>${money(asking)}</strong>.${offerPrice != null && offerPrice !== asking ? ` Suggested offer: <strong>${offer}</strong>.` : ""}</p>` : "")
    : (asking != null ? `<p>${askingLabel}: <strong>${money(asking)}</strong>.${launchPrice != null && launchPrice !== asking ? ` Recommended launch: <strong>${launch}</strong>.` : ""}</p>` : "")))) : ""}
${sections.comparables ? chapter("Current competition and recent closes", "Competition and market checks.", (competition.length ? table(["Property / MLS", "Position", "Interpretation"], competition.map((c, i) => [addr(c, sold.length + i) + reference(c), `${display(STATUS[c.status])} ${money(c.listPrice ?? c.originalListPrice)}<br>${c.daysOnMarket == null ? "–" : `${num(c.daysOnMarket)} days`}`, audience === "agent" && c.notes ? esc(c.notes) : showAddress(c) ? display(c.condition) : "–"])) : `<p>No active or pending listings were collected for this CMA. The data sources used here report closed sales; ${buyer ? "check the MLS for homes competing for your buyer today." : "check the MLS for homes buyers can see today before launch."}</p>`) +
  (recent.length ? block("Additional recent closes", table(["Property", "Closed", "Sold"], recent.map((c, i) => [addr(c, sold.length + competition.length + i), date(c.soldDate), money(c.soldPrice)]))) : "") +
  (a?.sold.count ? `<p class="small">Selected sale median ${money(a.sold.medianPrice)} · Average days on market ${num(a.sold.avgDom)} · Median days on market ${num(a.sold.medianDom)} · Sold-to-list ${a.soldToListRatio ? `${(a.soldToListRatio * 100).toFixed(1)}%` : "–"}</p>` : "") + block(sameStreetRange ? "Same street, both ends of the market" : buyer ? "What the competition means for your offer" : "What the competition means for this listing", competitionText) + marketContext) : ""}
${sections.recommendations && buyer ? chapter("Offer prices", "Three offer positions.", table(["Position", "Offer", "Use when"], [
  ["Opening", lowerPrice, `Low end of the value range${adjusted.length ? ` (lowest adjusted sale ${money(Math.min(...adjusted))})` : ""}. Start here when the home has sat on the market, needs work, or there is no competing offer.`],
  ["Suggested", offer, `${content.recommendedListPrice != null ? "Your agent's suggested offer." : "The weighted value from the comparable sales."}${indication != null && offerPrice !== indication ? ` The weighted indication is ${money(indication)}.` : ""}`],
  ["Walk-away", upperPrice, `Top of the value range${adjusted.length ? ` (highest adjusted sale ${money(Math.max(...adjusted))})` : ""}. Above this you pay more than the evidence supports; an appraisal may come in short.`],
]) + (asking != null ? `<p>Asking price: <strong>${money(asking)}</strong>.${range ? asking > range.high ? " It is above the value range: expect to negotiate down, and plan for an appraisal gap if you pay close to asking." : asking < range.low ? " It is below the value range: expect competition and be ready to offer near or above asking." : " It is inside the value range." : ""}</p>` : "") + block("Offer recommendation", para(content.pricingRecommendation) + "<p>The offer positions are planning figures from the selected comparable sales, not an appraisal. Your agent confirms them against the newest listings before you write.</p>")) : ""}
${sections.recommendations && !buyer ? chapter("Pricing strategy", "Three launch positions.", table(["Position", "List price", "Use when"], [
  ["Momentum", lowerPrice, `Low end of the adjusted sales${adjusted.length ? ` (lowest ${money(Math.min(...adjusted))})` : ""}. Use when a quick sale matters more than top dollar.`],
  ["Market", launch, `${launchContext}${indication != null ? ` The weighted indication is ${money(indication)}.` : ""}`],
  ["Prepared", upperPrice, `Top of the value range${adjusted.length ? ` (highest adjusted sale ${money(Math.max(...adjusted))})` : ""}. Use only after the agreed preparation is done and competition supports it.`],
]) + outsideRange + (asking != null && launchPrice !== asking ? `<p>${askingLabel}: <strong>${money(asking)}</strong>. The Market row shows the recommended launch price.</p>` : "") + block("What preparation can change", para(content.pricingRecommendation) + "<p>Preparation can improve how buyers compare the home with competing listings. Confirm the work and its cost before assuming it supports a higher price. The range endpoints are planning scenarios, subject to a fresh review before launch.</p><p>Review showings and feedback during the first two weeks.</p>")) : ""}
${sections.recommendations && buyer && full ? chapter("Making the offer", "Write a strong, safe offer.", para(content.marketingRecommendations) +
  block("Before you write", "<p>Have your pre-approval letter or proof of funds ready, and agree your walk-away price before you see the counteroffer.</p>") +
  block("Terms that matter", `<p>Earnest money, closing date, inspection and appraisal contingencies can matter as much as price.${attached ? " Review the association documents, FHA status and rental rules before the attorney review ends." : ""}</p>`) +
  block("Inspection and appraisal", "<p>Use the inspection to confirm condition, not to renegotiate small items. If the appraisal comes in low, the value range here helps decide how much of the gap to cover.</p>") +
  block("Negotiate", "<p>Your agent presents the offer, handles counteroffers and keeps you inside the walk-away price.</p>")) : ""}
${sections.recommendations && !buyer && full ? chapter("The SpaceMatch listing plan", "Present the home well.", para(content.marketingRecommendations) +
  block("Prepare", `<p>Confirm property facts and agree on the work to complete before launch.${attached ? " Gather the association documents, FHA status and rental rules." : ""}${Object.keys(differences).length ? ` Resolve the ${esc(Object.keys(differences).map(k => k.toLowerCase()).join(", "))} differences first.` : ""}</p>`) +
  block("Photograph and explain", "<p>Plan photography and describe the property's confirmed features.</p>") +
  block("Launch and distribute", "<p>Confirm the listing price, marketing channels and showing instructions.</p>") +
  block("Measure the response", "<p>Review showings, feedback and comparable listings after launch.</p>")) : ""}
${sections.recommendations ? buyer
  ? chapter("Next steps", "Before you write the offer.", `<ol>${buyerSteps.map(x => `<li>${x}</li>`).join("")}</ol>` + block("Then write the offer.", "<p>Pick the offer position, agree the terms and send it with your pre-approval.</p>") + block(agentName, `<p>${contact}</p>`))
  : chapter("Next steps", "Before we set the final price.", `<ol>${steps.map(x => `<li>${x}</li>`).join("")}</ol>` + block("Then choose the launch date.", "<p>Confirm the facts, agree on preparation and photography, then review competition before launch.</p>") + block(agentName, `<p>${contact}</p>`)) : ""}
${appendix.join("")}
${chapter(showSources ? "Sources" : "CMA", showSources ? "Sources and reproduction notes." : "CMA methodology and notes.", `<ul>${sourceNotes}<li>CMA search · ${num(r.params.radiusMi)} mi radius · ${num(r.params.soldWithinDays)}-day lookback · Collected ${date(r.dataCollectedAt)}</li>${(a?.method ?? []).map(note => `<li>${esc(note)}</li>`).join("")}</ul>` + block("Prepared by " + preparer, `<p>${esc(BRAND)}. ${esc(DISCLAIMER)} Information should be verified before reliance.</p>`))}
</main></body></html>`;
}

const providerCanShare = (source: string) => providerById(source)?.redistributable === true;

export const REPORT_STYLE = `
*{box-sizing:border-box}
body{margin:0;color:#3a3733;background:white;font:13pt/1.38 Mada,Arial,sans-serif}
.sheet{overflow-wrap:anywhere}
.brand{display:block;width:167pt;height:37.33pt;object-fit:contain;object-position:left center;margin:0 0 25pt -1.5pt}
.cover .brand{width:155pt}
.eyebrow{font-size:8pt;letter-spacing:1.45pt;text-transform:uppercase;color:#9c7433;margin:0 0 13pt;break-after:avoid}
h1,h2,h3,.price-pair b{font-family:Playfair,Georgia,serif;font-weight:400;margin:0;break-after:avoid}
h1,h2,.price-pair b{font-size:29pt;line-height:1.13}
h3{font-size:17pt;line-height:1.22;margin:0 0 7pt}
.accent{background:#9c7433;width:48pt;height:1.2pt;margin:12pt 0 13pt;break-after:avoid}
p{margin:0 0 10pt;orphans:2;widows:2}
ul,ol{margin:0 0 14pt;padding-left:18pt}
li{margin:0 0 9pt}
.small{font-size:11pt}
table{width:100%;border-collapse:collapse;margin:0 0 12pt;table-layout:fixed}
th,td{padding:5pt 4pt;text-align:left;vertical-align:top;border-bottom:.45pt solid #c9c7c1}
th{font-size:10pt;letter-spacing:.55pt;font-weight:400;text-transform:uppercase;color:#9c7433}
td{font-size:12pt;line-height:1.25}
thead{display:table-header-group}
tr{break-inside:avoid}
.facts-table th:first-child,.sales-table th:first-child{width:26%}
.facts-table th:nth-child(2){width:49%}
.grid-table th:first-child{width:31%}
.block{border-top:.85pt solid #9c7433;padding-top:8pt;margin:10pt 0 12pt}
.two-columns,.price-pair{display:grid;grid-template-columns:1fr 1fr;gap:14pt}
.price-pair{margin:12pt 0 13pt;font-size:12pt}
.price-pair b{display:block}
.byline{padding-top:6pt;border-top:.85pt solid #9c7433;margin:0 0 8pt}
.profile{margin:0 0 11pt;break-inside:avoid}
.profile h3{margin:0 0 6pt}
.comp-photo{display:block;width:100%;height:114pt;object-fit:cover;margin:0 0 7pt}
.portrait{display:block;width:100%;height:230pt;object-fit:cover;margin:0 0 12pt}
.cover{color:white;background:#0b0b0b}
.cover .eyebrow{color:#d9bc8b}
.cover .address{font-size:17pt;margin:0 0 15pt}
.cover-media{width:min(100%,477pt);height:313pt;display:block;object-fit:cover}
.media-empty{display:grid;place-items:center;background:#f2efea;color:#6d6256;font-size:11pt;text-align:center}
.cover .media-empty{background:#20201e;color:#d3ccc0}
.caption{font-size:12pt;line-height:1.28;margin:7pt 0}
.cover-footer{font:7pt Mada;text-transform:uppercase;letter-spacing:.55pt;border-top:.5pt solid #6b655b;padding-top:3pt;margin-top:auto}
.cover-footer span{float:right}
.screen-footer{font-size:7pt;text-transform:uppercase;border-top:.5pt solid #c9c7c1;padding-top:4pt;margin-top:auto}
.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8pt;margin-bottom:12pt}
.kpi{border:1px solid #e7e5e4;padding:7pt}.kpi b{display:block}.kpi span{font-size:10pt}
.n{text-align:right}.muted{color:#6b655b}
${PORTAL_CSS}
@media print{
  body{background:transparent}
  .cover{page:cover;position:relative;min-height:792pt;padding:34pt 46.5pt 48pt}
  .cover-footer{position:absolute;bottom:24pt;left:46.5pt;right:46.5pt}
  .sheet + .sheet{break-before:page}
  .screen-footer{display:none}
}
@media screen{
  body{background:#edeae5}
  main{padding:12px}
  .sheet{box-sizing:border-box;max-width:612pt;min-height:792pt;padding:34pt 46.5pt 24pt;margin:0 auto 16px;background:#fff;display:flex;flex-direction:column}
  .cover{background:#0b0b0b}
  @media(max-width:650px){main{padding:6px}.sheet{padding:21pt 20pt;min-height:0}.cover-media{height:auto;min-height:170pt}.two-columns{gap:7pt}}
}
`;
