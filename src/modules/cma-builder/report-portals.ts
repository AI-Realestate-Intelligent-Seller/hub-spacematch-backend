// CMA report sections built from the portal data (Zillow, Redfin, Realtor.com) and the county building record:
// photos, facts side by side, online estimates (chart), market signals, price and tax history (chart),
// location and risk, and the comparables the portals list. All text is escaped; images are data: URIs.
import { esc } from "../../integrations/email/layout.js";
import { type PortalPage, type PortalsResult, SITE_LABEL } from "../property-intelligence/portals/portal.types.js";

const money = (n: number | null | undefined) => (n == null ? "–" : `$${Math.round(n).toLocaleString("en-US")}`);
const num = (n: number | null | undefined, d = 0) => (n == null ? "–" : n.toLocaleString("en-US", { maximumFractionDigits: d }));
const date = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "–");

/** Horizontal bars with an optional dashed marker (same look as the report's other charts). */
export function hBars(rows: { label: string; value: number; low?: number; high?: number }[], marker: { label: string; value: number } | null): string {
  if (!rows.length) return "";
  const W = 640, rowH = 26, left = 170;
  const H = rows.length * rowH + 30;
  const max = Math.max(...rows.map(r => r.high ?? r.value), marker?.value ?? 0) * 1.1;
  const min = Math.min(...rows.map(r => r.low ?? r.value), marker?.value ?? Infinity) * 0.85;
  const x = (v: number) => left + ((W - left - 80) * (v - min)) / Math.max(1, max - min);
  const body = rows.map((r, i) => {
    const y = 8 + i * rowH;
    const range = r.low && r.high && r.high > r.low ? `<line x1="${x(r.low)}" x2="${x(r.high)}" y1="${y + 9}" y2="${y + 9}" stroke="#77551e" stroke-width="2"/><line x1="${x(r.low)}" x2="${x(r.low)}" y1="${y + 4}" y2="${y + 14}" stroke="#77551e"/><line x1="${x(r.high)}" x2="${x(r.high)}" y1="${y + 4}" y2="${y + 14}" stroke="#77551e"/>` : "";
    return `<text x="${left - 8}" y="${y + 13}" text-anchor="end" font-size="10" fill="#57534e">${esc(r.label)}</text>
<rect x="${left}" y="${y + 3}" width="${Math.max(2, x(r.value) - left)}" height="12" rx="3" fill="#D9BC8C"/>${range}
<circle cx="${x(r.value)}" cy="${y + 9}" r="4" fill="#0A0A0A"/>
<text x="${Math.max(x(r.value), r.high ? x(r.high) : 0) + 8}" y="${y + 13}" font-size="10" fill="#0A0A0A">${esc(money(r.value))}${r.low && r.high ? ` (${esc(money(r.low))}–${esc(money(r.high))})` : ""}</text>`;
  }).join("");
  const m = marker
    ? `<line x1="${x(marker.value)}" x2="${x(marker.value)}" y1="2" y2="${H - 20}" stroke="#9C7434" stroke-width="2" stroke-dasharray="4 3"/>
<text x="${x(marker.value)}" y="${H - 6}" text-anchor="middle" font-size="10" font-weight="700" fill="#9C7434">${esc(marker.label)} ${esc(money(marker.value))}</text>`
    : "";
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Online estimates chart">${body}${m}</svg>`;
}

/** Line chart by year (one or two series). */
export function yearLines(series: { label: string; color: string; points: { year: number; value: number }[] }[], fmt: (n: number) => string): string {
  const pts = series.flatMap(s => s.points);
  if (pts.length < 2) return "";
  const W = 640, H = 220, L = 60, R = 20, T = 16, B = 34;
  const years = [...new Set(pts.map(p => p.year))].sort((a, b) => a - b);
  const y0 = years[0]!, y1 = years[years.length - 1]!;
  const vmax = Math.max(...pts.map(p => p.value)) * 1.1;
  const x = (yr: number) => L + ((W - L - R) * (yr - y0)) / Math.max(1, y1 - y0);
  const y = (v: number) => T + (H - T - B) * (1 - v / vmax);
  const grid = [0, 0.5, 1].map(f => `<line x1="${L}" x2="${W - R}" y1="${y(vmax * f)}" y2="${y(vmax * f)}" stroke="#ece8e1"/><text x="${L - 6}" y="${y(vmax * f) + 3}" text-anchor="end" font-size="9" fill="#78716c">${esc(fmt(vmax * f))}</text>`).join("");
  const ticks = years.filter((_, i) => years.length <= 10 || i % Math.ceil(years.length / 10) === 0 || i === years.length - 1)
    .map(yr => `<text x="${x(yr)}" y="${H - 18}" text-anchor="middle" font-size="9" fill="#78716c">${yr}</text>`).join("");
  const lines = series.filter(s => s.points.length).map(s => {
    const p = [...s.points].sort((a, b) => a.year - b.year);
    return `<polyline fill="none" stroke="${s.color}" stroke-width="2" points="${p.map(q => `${x(q.year)},${y(q.value)}`).join(" ")}"/>${p.map(q => `<circle cx="${x(q.year)}" cy="${y(q.value)}" r="2.5" fill="${s.color}"/>`).join("")}`;
  }).join("");
  const legend = series.filter(s => s.points.length).map((s, i) => `<rect x="${L + i * 150}" y="${H - 9}" width="10" height="3" fill="${s.color}"/><text x="${L + i * 150 + 14}" y="${H - 5}" font-size="9" fill="#57534e">${esc(s.label)}</text>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="History chart">${grid}${ticks}${lines}${legend}</svg>`;
}

type Ctx = {
  portals: PortalsResult;
  images: Record<string, string>;
  audience: "agent" | "seller";
  showPhotos: boolean;
  showSources?: boolean;
  value: number | null;
  chapter: (kicker: string, title: string, body: string) => string;
};

const ok = (p: PortalsResult) => p.pages.filter(pg => pg.ok);

export function coverPhoto(c: Ctx): string {
  const first = c.showPhotos ? c.portals.photos.map(ph => c.images[ph.key]).find(Boolean) : undefined;
  return first ? `<img class="cover-photo" src="${first}" alt="The home">` : "";
}

export function photosChapter(c: Ctx): string {
  if (!c.showPhotos) return "";
  const imgs = c.portals.photos.map(ph => ({ src: c.images[ph.key], site: ph.source })).filter(x => x.src);
  if (imgs.length < 2) return "";
  return c.chapter("The home", "Photos", `<div class="gallery">${imgs.map(i => `<img src="${i.src}" alt="">`).join("")}</div>
${c.showSources ? `<p class="small muted">Listing photos as published on ${esc(SITE_LABEL[imgs[0]!.site])}.</p>` : ""}`);
}

export function factsChapter(c: Ctx): string {
  const rows = c.portals.factRows;
  if (!rows.length) return "";
  const cols = [
    ["subject", "This CMA"] as const,
    ...ok(c.portals).map(p => [p.site, SITE_LABEL[p.site]] as const),
    ...(c.portals.county ? ([["county", "County record"]] as const) : []),
  ];
  const conflicts = rows.filter(r => r.conflict);
  return c.chapter("Facts from every source", "Property facts across sources", `<table><thead><tr><th>Fact</th>${cols.map(([, l]) => `<th>${esc(l)}</th>`).join("")}</tr></thead><tbody>
${rows.map(r => `<tr${c.audience === "agent" && r.conflict ? ' class="conflict"' : ""}><td>${esc(r.label)}${c.audience === "agent" && r.conflict ? ' <span class="flag">check</span>' : ""}</td>${cols.map(([k]) => `<td>${esc(r.values[k] ?? "–")}</td>`).join("")}</tr>`).join("")}
</tbody></table>
${c.audience === "agent" && conflicts.length ? `<div class="warn"><b>Sources disagree on ${conflicts.length} fact${conflicts.length > 1 ? "s" : ""}:</b> ${esc(conflicts.map(r => r.label).join(", "))}. Confirm with the seller and the listing before relying on them.</div>` : ""}
<p class="small muted">Listing facts come from the MLS as shown on each portal; the county record is the Cook County Assessor's building record${c.portals.county?.taxYear ? ` (${c.portals.county.taxYear})` : ""}.</p>`);
}

export function estimatesChapter(c: Ctx): string {
  const rows = ok(c.portals).flatMap(p => p.estimates.map(e => ({ ...e, label: e.label })));
  if (!rows.length) return "";
  const rent = ok(c.portals).map(p => p.rentEstimate).find(Boolean);
  const avg = Math.round(rows.reduce((s, r) => s + r.value, 0) / rows.length);
  return c.chapter("Online estimates", "What the portals say", `${hBars(rows, c.value ? { label: "This CMA", value: c.value } : null)}
<div class="kpis">
<div class="kpi"><span>Average online estimate</span><b>${money(avg)}</b></div>
<div class="kpi"><span>Lowest – highest</span><b>${money(Math.min(...rows.map(r => r.low ?? r.value)))} – ${money(Math.max(...rows.map(r => r.high ?? r.value)))}</b></div>
${rent ? `<div class="kpi"><span>Rent estimate (Zillow)</span><b>${money(rent)}/mo</b></div>` : ""}
${c.value ? `<div class="kpi"><span>This CMA vs online average</span><b>${c.value >= avg ? "+" : "−"}${money(Math.abs(c.value - avg))}</b></div>` : ""}
</div>
<p class="small muted">Automated estimates from Zillow, Redfin and Realtor.com, shown for reference. The value in this report comes from the comparable sales and adjustments, not from these estimates.</p>`);
}

export function marketChapter(c: Ctx): string {
  const pages = ok(c.portals);
  const tiles: string[] = [];
  for (const p of pages) {
    if (p.facts.daysOnSite != null) tiles.push(`<div class="kpi"><span>Days on ${esc(SITE_LABEL[p.site])}</span><b>${num(p.facts.daysOnSite)}</b></div>`);
    if (p.facts.views != null) tiles.push(`<div class="kpi"><span>${esc(SITE_LABEL[p.site])} views · saves</span><b>${num(p.facts.views)} · ${num(p.facts.saves)}</b></div>`);
  }
  const rf = pages.find(p => p.site === "redfin")?.market;
  if (rf?.avgDaysToPending) tiles.push(`<div class="kpi"><span>Area: days to pending</span><b>${num(rf.avgDaysToPending)}</b></div>`);
  if (rf?.saleToListPct) tiles.push(`<div class="kpi"><span>Area sale-to-list</span><b>${num(rf.saleToListPct, 1)}%</b></div>`);
  const offers = pages.filter(p => p.market.strongOffer).map(p => `${SITE_LABEL[p.site]}: ${money(p.market.strongOffer)}+ ${p.market.strongOfferChance ? `(${p.market.strongOfferChance})` : ""}`);
  if (!tiles.length && !offers.length) return "";
  return c.chapter("Online activity", "How buyers are responding online", `<div class="kpis">${tiles.join("")}</div>
${offers.length ? `<p><strong>Strong-offer guidance shown to buyers</strong> · ${esc(offers.join(" · "))}</p>` : ""}`);
}

export function historyChapter(c: Ctx): string {
  const pages = ok(c.portals);
  // One row per date + event, first source wins; rentals noted.
  const seen = new Set<string>();
  const hist = pages.flatMap(p => p.history.map(h => ({ ...h, site: p.site })))
    .filter(h => h.date && !seen.has(`${h.date}|${h.event.toLowerCase().slice(0, 10)}`) && seen.add(`${h.date}|${h.event.toLowerCase().slice(0, 10)}`))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 14);
  const taxSrc = [...pages].sort((a, b) => b.taxes.length - a.taxes.length)[0];
  const taxes = taxSrc?.taxes ?? [];
  const chart = yearLines(
    [
      { label: "Property tax", color: "#9C7434", points: taxes.filter(t => t.tax).map(t => ({ year: t.year, value: t.tax! })) },
      { label: "Assessed value", color: "#0A0A0A", points: taxes.filter(t => t.assessed).map(t => ({ year: t.year, value: t.assessed! })) },
    ],
    n => money(n),
  );
  if (!hist.length && !chart) return "";
  return c.chapter("History", "Price and tax history", `${hist.length ? `<table><thead><tr><th>Date</th><th>Event</th><th class="n">Price</th>${c.showSources ? "<th>Source</th>" : ""}</tr></thead><tbody>${hist.map(h => `<tr><td>${esc(date(h.date))}</td><td>${esc(h.event)}</td><td class="n">${money(h.price)}</td>${c.showSources ? `<td>${esc(SITE_LABEL[h.site])}</td>` : ""}</tr>`).join("")}</tbody></table>` : ""}
${chart ? `<h3>Property tax and assessment by year</h3>${chart}${c.showSources ? `<p class="small muted">From ${esc(SITE_LABEL[taxSrc!.site])} (county tax records).</p>` : ""}` : ""}`);
}

export function locationChapter(c: Ctx): string {
  const pages = ok(c.portals);
  const s = Object.assign({}, ...pages.map(p => p.scores)) as PortalPage["scores"];
  const tile = (label: string, v: number | undefined, out = 100) => (v == null ? "" : `<div class="kpi"><span>${esc(label)}</span><b>${num(v)}/${out}</b></div>`);
  const tiles = [tile("Walk score", s.walk), tile("Transit score", s.transit), tile("Bike score", s.bike), tile("Flood risk", s.flood, 10), tile("Fire risk", s.fire, 10), tile("Heat risk", s.heat, 10), tile("Wind risk", s.wind, 10), tile("Air quality risk", s.air, 10)].join("");
  const zone = pages.map(p => p.floodZone).find(Boolean);
  const schools = pages.flatMap(p => p.schools);
  if (!tiles && !zone && !schools.length) return "";
  return c.chapter("Location", "Location, schools and risk", `${tiles ? `<div class="kpis">${tiles}</div>` : ""}
${zone ? `<p><strong>Flood zone</strong> · FEMA Zone ${esc(zone)}</p>` : ""}
${schools.length ? `<table><thead><tr><th>Nearby school</th><th>Grades</th><th class="n">Distance</th><th class="n">GreatSchools</th></tr></thead><tbody>${schools.map(sc => `<tr><td>${esc(sc.name)}</td><td>${esc(sc.grades ?? "–")}</td><td class="n">${sc.distanceMi == null ? "–" : `${num(sc.distanceMi, 1)} mi`}</td><td class="n">${sc.rating == null ? "–" : `${sc.rating}/10`}</td></tr>`).join("")}</tbody></table><p class="small muted">Ratings from GreatSchools as shown on Zillow. Confirm school assignment with the district.</p>` : ""}
<p class="small muted">Scores from Walk Score, First Street and Local Logic as shown on Zillow and Redfin.</p>`);
}

export function portalCompsChapter(c: Ctx, compPhoto: (url?: string) => string | undefined): string {
  // Sale dates confirmed from county records live on the candidates (Zillow's cards show none).
  const dated = new Map(((c.portals as { candidates?: { sourceUrl?: unknown; soldDate?: unknown }[] }).candidates ?? []).map(k => [String(k.sourceUrl ?? ""), typeof k.soldDate === "string" ? k.soldDate : undefined]));
  const comps = ok(c.portals).flatMap(p => p.comps.map(x => ({ ...x, site: p.site, soldDate: x.soldDate ?? (x.url ? dated.get(x.url) : undefined) })));
  if (!comps.length) return "";
  return c.chapter("Online comparables", "Comparable sales the portals list", `<table><thead><tr>${c.showPhotos ? "<th></th>" : ""}<th>Property</th><th class="n">Price</th><th>Sold</th><th class="n">Bd/Ba</th><th class="n">Sq ft</th><th>Source</th></tr></thead><tbody>
${comps.map(x => {
  const img = c.showPhotos ? compPhoto(x.photoUrl) : undefined;
  return `<tr>${c.showPhotos ? `<td style="width:84px">${img ? `<img class="thumb" src="${img}" alt="">` : ""}</td>` : ""}<td>${esc(x.address)}${x.zip ? ` <span class="muted">${esc(x.zip)}</span>` : ""}</td><td class="n">${money(x.price)}</td><td>${x.soldDate ? esc(date(x.soldDate)) : "–"}</td><td class="n">${num(x.beds, 1)}/${num(x.baths, 1)}</td><td class="n">${num(x.sqft)}</td><td>${esc(SITE_LABEL[x.site])}</td></tr>`;
}).join("")}
</tbody></table>
<p class="small muted">The homes Zillow and Redfin compare this property with. Those with a confirmed sale date are also offered to the valuation above; dates without one were checked against Cook County recorded sales.</p>`);
}

export const PORTAL_CSS = `
.cover-photo { width: 100%; max-height: 300px; object-fit: cover; border-radius: 6px; margin: 0 0 18px; display: block; }
.gallery { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
.gallery img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 6px; break-inside: avoid; }
.thumb { width: 76px; height: 52px; object-fit: cover; border-radius: 4px; display: block; }
.profile-photo { width: 100%; max-height: 180px; object-fit: cover; border-radius: 6px; margin: 4px 0 6px; }
tr.conflict td { background: #fff7ed; }
.flag { background: #fed7aa; color: #7c2d12; font-size: 8px; font-weight: 700; padding: 1px 5px; border-radius: 3px; text-transform: uppercase; }
`;
