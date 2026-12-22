// The lease analysis report: the same look as the sale CMA (fonts, sheets, brand), with rent wording, a rental
// comparables table and three monthly rent positions. renderReportHtml hands lease reports here.
import { esc } from "../../integrations/email/layout.js";
import { SITE_LABEL } from "../property-intelligence/portals/portal.types.js";
import { PUBLIC_RECORDS } from "../property-intelligence/review.js";
import type { CmaComparableRow, CmaReportRow } from "./cma-builder.model.js";
import { reportStyleOf } from "./cma-builder.types.js";
import { finalValue, type ListingInfo, recommendedRange } from "./cma-builder.view.js";
import type { ReportAgent } from "./report-images.js";
import { BRAND, block, date, display, money, num, para, REPORT_STYLE, reportAssets, table, TYPE } from "./report-html.js";
import { providerById } from "./providers/index.js";

export const LEASE_DISCLAIMER =
  "This lease analysis was prepared and reviewed by a licensed real estate agent from rental listings near the property. It is an opinion of a likely monthly rent range, not an appraisal. The comparables are asking rents, not signed leases. Rents depend on condition, timing, lease terms and tenant demand, and may change.";

const perMonth = (n?: number | null) => (n == null ? "–" : `${money(n)}/mo`);
const rentOf = (c: CmaComparableRow) => (c.status === "sold" ? c.soldPrice : (c.listPrice ?? c.originalListPrice)) ?? null;

export async function renderLeaseHtml(opts: { report: CmaReportRow; comps: CmaComparableRow[]; listing: ListingInfo; audience: "agent" | "seller"; preview?: boolean; images?: Record<string, string>; agent?: ReportAgent | null }): Promise<string> {
  const { report: r, audience, agent, listing } = opts;
  const fonts = await reportAssets();
  const a = r.analysis;
  const { content, subject } = r;
  const full = reportStyleOf(content) === "full";
  const sections = content.sections ?? { overview: true, comparables: true, market: false, adjustments: true, recommendations: true };
  const range = recommendedRange(r);
  const estimate = finalValue(r);
  const recommended = content.recommendedListPrice ?? estimate;
  const asking = subject.askingPrice ?? null;
  const selected = opts.comps.filter(c => c.selected && (rentOf(c) ?? 0) > 0);
  const scores = new Map(a?.scores.map(row => [row.id, row]) ?? []);
  const shareable = (c: CmaComparableRow) => c.source === "manual" || c.source === "csv" || c.source === PUBLIC_RECORDS || providerById(c.source)?.redistributable === true;
  const showAddress = (c: CmaComparableRow) => audience === "agent" || (content.showCompAddressesToSeller !== false && shareable(c));
  const addr = (c: CmaComparableRow, i: number) => (showAddress(c) ? esc(c.address) : `Rental ${i + 1}`);
  const street = subject.street || subject.address.split(",")[0] || subject.address;
  const location = [subject.city, [subject.state, subject.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const preparer = r.publishedByName ?? r.reviewedByName ?? r.requestedByName;
  const agentName = agent?.name || listing.agentName;
  const phone = agent?.phone ?? "";
  const footerPhone = phone.replace(/[^+\d(). -]/g, "");
  const contact = [agent?.title ? `${agent.title} · SpaceMatch Inc.` : "SpaceMatch Inc.", agent?.licenseNo ? `License ${agent.licenseNo}` : null, phone, listing.agentEmail, content.agentOfficeAddress].filter(Boolean).map(line => esc(String(line))).join("<br>");
  const chapter = (kicker: string, title: string, body: string) => `<section class="sheet"><img class="brand" src="${fonts.light}" alt="SpaceMatch and Real Broker"><div class="eyebrow">${esc(kicker)}</div><h2>${esc(title)}</h2><div class="accent"></div>${body}<div class="screen-footer">${esc(BRAND)}</div></section>`;
  const images = opts.images ?? {};
  const showPhotos = audience === "agent" || content.showPortalPhotos !== false;
  const coverPhoto = showPhotos ? content.portals?.photos.map(p => images[p.key]).find(Boolean) : undefined;
  const pages = content.portals?.pages.filter(p => p.ok) ?? [];
  const rentEstimates = pages.filter(p => typeof p.rentEstimate === "number" && p.rentEstimate > 0).map(p => [esc(SITE_LABEL[p.site]), perMonth(p.rentEstimate)]);
  const rangeText = range ? `${money(range.low)}–${money(range.high)}` : "–";
  const rents = selected.map(rentOf).filter((n): n is number => n != null);
  const span = rents.length ? (Math.min(...rents) === Math.max(...rents) ? money(rents[0]) : `${money(Math.min(...rents))} to ${money(Math.max(...rents))}`) : null;

  const facts: [string, string][] = [
    ["Property", TYPE[subject.propertyType] ?? subject.propertyType],
    ["Bedrooms", num(subject.beds)],
    ["Bathrooms", num(subject.baths)],
    ["Living area", subject.sqft == null ? "–" : `${num(subject.sqft)} sq ft`],
    ["Year built", subject.yearBuilt == null ? "–" : String(subject.yearBuilt)],
    ["Parking", subject.garageSpaces == null ? "–" : `${num(subject.garageSpaces)} garage space${subject.garageSpaces === 1 ? "" : "s"}`],
    ...(asking != null ? [["Owner's asking rent", perMonth(asking)] as [string, string]] : []),
  ];
  const features = (subject.features ?? []).filter(Boolean).slice(0, 12);

  const compRows = selected.map((c, i) => {
    const s = scores.get(c.id);
    const ppsf = c.sqft && rentOf(c) ? `$${(rentOf(c)! / c.sqft).toFixed(2)}` : "–";
    return [
      addr(c, i) + (audience === "agent" && c.sourceUrl ? `<br><span class="small">${esc(c.sourceUrl)}</span>` : ""),
      `${num(c.beds)} bd · ${num(c.baths)} ba`,
      c.sqft == null ? "–" : num(c.sqft),
      perMonth(rentOf(c)),
      ppsf,
      c.distanceMi == null ? "–" : `${num(c.distanceMi)} mi`,
      s?.adjustedValue != null && s.adjustedValue !== rentOf(c) ? perMonth(s.adjustedValue) : "–",
    ];
  });

  const quick = range?.low ?? (recommended != null ? recommended * 0.97 : null);
  const stretch = range?.high ?? (recommended != null ? recommended * 1.03 : null);
  const positions = table(["Position", "Monthly rent", "Use when"], [
    ["Lease quickly", perMonth(quick), "Vacancy costs more than a lower rent: the home is empty now, or the season is slow."],
    ["Market", `<strong>${perMonth(recommended)}</strong>`, "The recommended rent: in line with the closest comparable rentals."],
    ["Stretch", perMonth(stretch), "The home is in better condition, or offers more, than the comparables, and you can wait for the right tenant."],
  ]);

  const valueNarrative = a?.status === "ok"
    ? `<p>${selected.length} comparable rental${selected.length === 1 ? "" : "s"} ${span ? `ask ${span} a month` : "were selected"}. After adjusting for size, bathrooms and parking, they indicate a monthly rent of <strong>${perMonth(estimate)}</strong>, with a likely range of ${rangeText}.</p>${asking != null && estimate != null ? `<p>The owner's asking rent of ${perMonth(asking)} is ${asking > (range?.high ?? estimate) ? "above" : asking < (range?.low ?? estimate) ? "below" : "within"} that range.</p>` : ""}`
    : `<p>There are not enough comparable rentals selected for a rent estimate yet.${span ? ` The rentals collected ask ${span} a month.` : ""}</p>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Lease analysis · ${esc(subject.address)}</title><style>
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
<div class="eyebrow">Lease analysis</div><h1>${esc(street)}</h1><div class="accent"></div>
<p class="address">${display(location)}</p>
${coverPhoto ? `<img class="cover-media" src="${esc(coverPhoto)}" alt="Subject property">` : '<div class="cover-media media-empty">Property photograph unavailable</div>'}
<div class="price-pair"><div><b>${rangeText}</b><div>Monthly rent range</div></div><div><b>${perMonth(recommended)}</b><div>${content.recommendedListPrice != null ? "Recommended rent" : "Estimated rent"}</div></div></div>
<div class="byline">Prepared for the owners of ${esc(street)}<br>By ${esc(preparer)} · SpaceMatch Inc.</div>
<p class="caption">${new Date(r.publishedAt ?? r.updatedAt).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "long" })} · ${r.publishedAt ? "Rent review" : opts.preview ? "Draft preview" : "Draft"}<br>Lease analysis. Not an appraisal.</p>
${r.override && audience === "agent" ? `<p>Agent override ${perMonth(r.override.value)} · ${esc(r.override.reason)}</p>` : ""}
<div class="cover-footer">${esc(BRAND)}<span>${footerPhone ? `${footerPhone} · ` : ""}1</span></div></section>
${chapter(full ? "A note from your agent" : "Summary", "The rent in brief.", (para(content.executiveSummary) || valueNarrative) + block(agentName, `<p>${contact}</p>`))}
${sections.overview ? chapter("The home", "What a tenant gets.", table(["Fact", "Value"], facts.map(([k, v]) => [esc(k), v])) + (features.length ? block("Features", `<ul>${features.map(f => `<li>${esc(f)}</li>`).join("")}</ul>`) : "")) : ""}
${sections.comparables ? chapter("Comparable rentals", "What similar homes ask.", (compRows.length
    ? table(["Rental", "Beds / baths", "Sq ft", "Asking rent", "Rent / sq ft", "Distance", "Adjusted"], compRows)
    : "<p>No comparable rentals are selected for this report.</p>")
  + (a?.sold.count ? `<p class="small">Selected rentals: median ${perMonth(a.sold.medianPrice)} · median ${a.sold.medianPpsf == null ? "–" : `$${a.sold.medianPpsf.toFixed(2)}`}/sq ft</p>` : "")
  + block("What the rentals indicate", valueNarrative)
  + (rentEstimates.length ? block("Online rent estimates", table(["Website", "Rent estimate"], rentEstimates) + "<p class=\"small\">Automated estimates, shown for reference. They don't see the home's condition.</p>") : "")) : ""}
${sections.recommendations ? chapter("Rent strategy", "Three rent positions.", positions + (content.pricingRecommendation ? block("Our recommendation", para(content.pricingRecommendation)) : "") + block("What moves the rent", "<p>Condition, parking, in-unit laundry, pet policy and the lease start date move rent the most. Homes listed in late spring and summer usually lease fastest.</p><p>Review inquiries and showings after the first week. If there are few, move toward the Lease quickly position.</p>")) : ""}
${sections.recommendations && full && content.marketingRecommendations ? chapter("Leasing plan", "Find the right tenant.", para(content.marketingRecommendations)) : ""}
${chapter("Lease analysis", "Method and notes.", `<ul><li>Rental search · ${num(r.params.radiusMi)} mi radius · Collected ${date(r.dataCollectedAt)}</li><li>Comparables are asking rents on rental listing websites, not signed leases.</li>${(a?.method ?? []).map(note => `<li>${esc(note)}</li>`).join("")}</ul>` + block("Prepared by " + preparer, `<p>${esc(BRAND)}. ${esc(LEASE_DISCLAIMER)} Information should be verified before reliance.</p>`))}
</main></body></html>`;
}
