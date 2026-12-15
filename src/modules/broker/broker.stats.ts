// Broker dashboard numbers from the broker's agents' rows. Pure: no database, no clock.
const DAY = 86_400_000;
const LIVE = new Set(["Coming soon", "Active", "Under contract"]);
const STATUSES = ["Preparing", "Coming soon", "Active", "Under contract", "Closed", "Withdrawn"];

export type DashAgent = { id: string; name: string; email: string; lastLoginAt: number | null; onboarded: boolean };
export type DashboardInput = {
  now: number;
  days: number;
  agents: DashAgent[];
  pendingRequests: number;
  listings: { id: string; address: string; agentEmail: string; status: string; priceCents: number | null; liveDate: string | null; createdAt: number; updatedAt: number }[];
  events: { listingId: string; kind: string; title: string; at: number }[];
  leads: { agentEmail: string; source: string; at: number; urgent: boolean }[];
  cmas: { listingId: string; at: number }[];
  metrics: { listingId: string; weekOf: string; zillowViews: number | null }[];
};

export type Dashboard = ReturnType<typeof buildDashboard>;

const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function buildDashboard(i: DashboardInput) {
  const start = i.now - i.days * DAY;
  const inPeriod = (t: number) => t >= start && t <= i.now;
  const byEmail = new Map(i.agents.map(a => [a.email, a]));
  const listingById = new Map(i.listings.map(l => [l.id, l]));
  const agentOfListing = (id: string) => byEmail.get(listingById.get(id)?.agentEmail ?? "");

  const events = i.events.filter(e => inPeriod(e.at) && listingById.has(e.listingId));
  const leads = i.leads.filter(l => inPeriod(l.at));
  const cmas = i.cmas.filter(c => inPeriod(c.at) && listingById.has(c.listingId));
  const live = i.listings.filter(l => LIVE.has(l.status));
  const count = (kind: string) => events.filter(e => e.kind === kind).length;

  const dom = live.filter(l => l.liveDate).map(l => Math.floor((i.now - Date.parse(`${l.liveDate}T00:00:00Z`)) / DAY));
  const startDay = ymd(start);
  const zillowViews = i.metrics.filter(m => m.weekOf >= startDay && listingById.has(m.listingId)).reduce((n, m) => n + (m.zillowViews ?? 0), 0);

  const kpis = {
    agents: i.agents.length,
    pendingRequests: i.pendingRequests,
    activeListings: live.length,
    listVolumeCents: live.reduce((n, l) => n + (l.priceCents ?? 0), 0),
    newListings: i.listings.filter(l => inPeriod(l.createdAt)).length,
    closedListings: i.listings.filter(l => l.status === "Closed" && inPeriod(l.updatedAt)).length,
    avgDaysOnMarket: dom.length ? Math.round(dom.reduce((a, b) => a + b, 0) / dom.length) : null,
    newLeads: leads.length,
    urgentLeads: leads.filter(l => l.urgent).length,
    showings: count("showing"),
    feedback: count("feedback"),
    offers: count("offer"),
    cmas: cmas.length,
    zillowViews,
  };

  const listingsByStatus = STATUSES.map(status => ({ status, count: i.listings.filter(l => l.status === status).length }));

  const weeks = Math.ceil(i.days / 7);
  const weekly = Array.from({ length: weeks }, (_, k) => {
    const from = i.now - (weeks - k) * 7 * DAY;
    const to = from + 7 * DAY;
    const within = (t: number) => t > from && t <= to;
    return {
      week: ymd(from + DAY),
      showings: events.filter(e => e.kind === "showing" && within(e.at)).length,
      leads: leads.filter(l => within(l.at)).length,
      newListings: i.listings.filter(l => inPeriod(l.createdAt) && within(l.createdAt)).length,
    };
  });

  const sources = new Map<string, number>();
  for (const l of leads) sources.set(l.source || "Other", (sources.get(l.source || "Other") ?? 0) + 1);
  const leadsBySource = [...sources].map(([source, n]) => ({ source, count: n })).sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));

  const leaderboard = i.agents
    .map(a => {
      const mine = i.listings.filter(l => l.agentEmail === a.email);
      const ids = new Set(mine.map(l => l.id));
      const myLive = mine.filter(l => LIVE.has(l.status));
      return {
        agentId: a.id,
        name: a.name,
        email: a.email,
        activeListings: myLive.length,
        volumeCents: myLive.reduce((n, l) => n + (l.priceCents ?? 0), 0),
        newListings: mine.filter(l => inPeriod(l.createdAt)).length,
        showings: events.filter(e => e.kind === "showing" && ids.has(e.listingId)).length,
        leads: leads.filter(l => l.agentEmail === a.email).length,
        cmas: cmas.filter(c => ids.has(c.listingId)).length,
        lastLoginAt: a.lastLoginAt,
        onboarded: a.onboarded,
      };
    })
    .sort((a, b) => b.volumeCents - a.volumeCents || b.activeListings - a.activeListings || a.name.localeCompare(b.name));

  const recentActivity = [...events]
    .sort((a, b) => b.at - a.at)
    .slice(0, 20)
    .map(e => ({ at: e.at, kind: e.kind, title: e.title, listingId: e.listingId, address: listingById.get(e.listingId)?.address ?? "", agentName: agentOfListing(e.listingId)?.name ?? "" }));

  const attention: { kind: "requests" | "agent" | "leads" | "listing"; text: string; agentId?: string; listingId?: string }[] = [];
  if (i.pendingRequests) attention.push({ kind: "requests", text: `${plural(i.pendingRequests, "agent")} asked to join your brokerage` });
  if (kpis.urgentLeads) attention.push({ kind: "leads", text: `${plural(kpis.urgentLeads, "new lead")} ${kpis.urgentLeads === 1 ? "needs" : "need"} a call or text` });
  for (const a of i.agents) {
    if (!a.lastLoginAt) attention.push({ kind: "agent", agentId: a.id, text: `${a.name} hasn't signed in yet` });
    else if (!a.onboarded) attention.push({ kind: "agent", agentId: a.id, text: `${a.name} hasn't finished their profile` });
  }
  const quietSince = i.now - 14 * DAY;
  for (const l of live.filter(l => l.status === "Active" && l.liveDate && Date.parse(l.liveDate) < quietSince)) {
    if (!i.events.some(e => e.listingId === l.id && e.kind === "showing" && e.at >= quietSince)) {
      attention.push({ kind: "listing", listingId: l.id, agentId: byEmail.get(l.agentEmail)?.id, text: `${l.address}: no showings in 14 days` });
    }
  }

  return { period: { days: i.days, start, end: i.now }, kpis, listingsByStatus, weekly, leadsBySource, leaderboard, recentActivity, attention };
}
