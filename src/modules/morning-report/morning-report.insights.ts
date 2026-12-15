import type { MorningReport } from "./morning-report.types.js";

function breakdown(labels: string[]) {
  const totals = new Map<string, number>();
  for (const label of labels) totals.set(label, (totals.get(label) ?? 0) + 1);
  return Array.from(totals, ([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

const activityNames: Record<string, string> = { showing: "Showings", feedback: "Feedback", offer: "Offers", cancelled: "Cancellations" };
const leadPaths = { form: "/inbox", desk: "/desk", lofty: "/new-leads" };

// Compute from the snapshot so archived reports and Slack use the same evidence.
export function insights(r: MorningReport) {
  const decisions: { question: string; detail: string; path: string; action: string }[] = [];
  const offers = new Set<string>();
  for (const a of r.activity) {
    if (a.kind !== "offer" || offers.has(a.listingId)) continue;
    offers.add(a.listingId);
    decisions.push({ question: "Who will review the offer with the seller?", detail: a.address,
      path: "/listings/" + a.listingId, action: "Review offer" });
  }
  for (const l of r.newLeads) {
    if (!l.urgent) continue;
    decisions.push({
      question: l.agentName ? `Should ${l.agentName} follow up or hand this lead off?` : "Who should take this lead?",
      detail: [l.name, l.source, l.status.replaceAll("_", " ")].join(" · "),
      path: leadPaths[l.origin], action: l.origin === "form" ? "Open inbox" : l.origin === "desk" ? "Open Lead Desk" : "Review leads",
    });
  }
  const prices = new Set<string>();
  for (const c of r.listingChanges) {
    if (c.field !== "price" || prices.has(c.listingId)) continue;
    prices.add(c.listingId);
    decisions.push({ question: "Should marketing materials be updated?", detail: `${c.address} · ${c.from ?? "—"} → ${c.to ?? "—"} · ${c.agentName}`,
      path: "/listings/" + c.listingId, action: "Check price" });
  }
  for (const n of r.needsAttention) {
    if (n.kind !== "listing") continue;
    decisions.push({ question: "Enter this week’s numbers or request them from the agent?", detail: n.label,
      path: "/listings/" + n.id, action: "Review listing" });
  }
  return {
    decisions,
    overview: [
      { label: "New leads", count: r.counts.newLeads },
      { label: "New listings", count: r.counts.newListings },
      { label: "Listing changes", count: r.counts.listingChanges },
      { label: "Listing events", count: r.counts.activity },
      { label: "Needs attention", count: r.counts.needsAttention },
    ].sort((a, b) => b.count - a.count),
    sources: breakdown(r.newLeads.map(l => l.source.trim() || "Other")),
    activity: breakdown(r.activity.map(a => activityNames[a.kind] ?? a.kind)),
    urgent: r.newLeads.filter(l => l.urgent).length,
    properties: new Set(r.activity.map(a => a.listingId)).size,
  };
}
