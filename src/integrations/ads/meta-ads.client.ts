// Meta (Instagram / Facebook) Marketing API, read-only: campaigns + lifetime insights for one ad account.
// Auth: a long-lived system-user token with ads_read (META_ADS_ACCESS_TOKEN).
import { config } from "../../config/index.js";
import type { Campaign } from "./campaign.js";

const GRAPH = "https://graph.facebook.com/v21.0";
const day = (s?: string) => (s ? s.slice(0, 10) : undefined);
const today = () => new Date().toISOString().slice(0, 10);

export const metaConfigured = () => config.ads.meta.isConfigured;

async function graph<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = new URL(path.startsWith("http") ? path : `${GRAPH}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${config.ads.meta.token}` }, signal: AbortSignal.timeout(20_000) });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok || json.error) throw new Error(`Meta Ads HTTP ${res.status}: ${json.error?.message ?? "request failed"}`.slice(0, 300));
  return json;
}

export async function metaCampaigns(): Promise<Campaign[]> {
  if (!metaConfigured()) throw new Error("Meta Ads isn't connected (META_ADS_ACCESS_TOKEN).");
  const account = config.ads.meta.account;
  type MC = { id: string; name: string; effective_status?: string; start_time?: string; stop_time?: string };
  type Page<T> = { data?: T[]; paging?: { cursors?: { after?: string }; next?: string } };
  const list: MC[] = [];
  let after: string | undefined;
  for (let i = 0; i < 5; i++) {
    const r = await graph<Page<MC>>(`/${account}/campaigns`, { fields: "id,name,effective_status,start_time,stop_time", limit: "100", ...(after ? { after } : {}) });
    list.push(...(r.data ?? []));
    after = r.paging?.cursors?.after;
    if (!r.paging?.next || !after) break;
  }
  type MI = { campaign_id: string; reach?: string; inline_link_clicks?: string; spend?: string; actions?: { action_type: string; value: string }[] };
  const ins = await graph<Page<MI>>(`/${account}/insights`, { level: "campaign", date_preset: "maximum", limit: "500", fields: "campaign_id,reach,inline_link_clicks,spend,actions" });
  const byId = new Map((ins.data ?? []).map(x => [x.campaign_id, x]));
  return list.map(c => {
    const m = byId.get(c.id);
    const act = (t: string) => Number(m?.actions?.find(a => a.action_type === t)?.value ?? 0);
    const es = (c.effective_status ?? "").toUpperCase();
    const end = day(c.stop_time);
    const start = day(c.start_time);
    const status = end && end < today() ? "ended" : start && start > today() ? "scheduled"
      : ["ACTIVE", "IN_PROCESS", "WITH_ISSUES"].includes(es) ? "running" : es === "PENDING_REVIEW" ? "scheduled" : "paused";
    return {
      id: c.id, name: c.name, status, start, end,
      reach: Number(m?.reach ?? 0), clicks: Number(m?.inline_link_clicks ?? 0),
      leads: act("lead") || act("onsite_conversion.lead_grouped"), spend: Number(m?.spend ?? 0),
    };
  });
}
