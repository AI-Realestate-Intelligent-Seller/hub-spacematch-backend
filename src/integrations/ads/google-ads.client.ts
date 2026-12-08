// Google Ads API (REST), read-only GAQL: campaigns + lifetime metrics for one customer account.
// Auth: developer token + an OAuth refresh token of a user who can see the account
// (GOOGLE_ADS_DEVELOPER_TOKEN, GOOGLE_ADS_CLIENT_ID/SECRET, GOOGLE_ADS_REFRESH_TOKEN).
import { config } from "../../config/index.js";
import type { Campaign } from "./campaign.js";

const day = (s?: string) => (s ? s.slice(0, 10) : undefined);
const today = () => new Date().toISOString().slice(0, 10);
let cached: { token: string; expires: number } | undefined;

export const googleAdsConfigured = () => config.ads.google.isConfigured;

async function accessToken() {
  if (cached && cached.expires > Date.now()) return cached.token;
  const g = config.ads.google;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: g.clientId!, client_secret: g.clientSecret!, refresh_token: g.refreshToken! }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !body.access_token) throw new Error(`Google Ads sign-in failed (HTTP ${res.status}): ${body.error ?? "no token"}`);
  cached = { token: body.access_token, expires: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 120) * 1000 };
  return cached.token;
}

export async function googleCampaigns(): Promise<Campaign[]> {
  if (!googleAdsConfigured()) throw new Error("Google Ads isn't connected (GOOGLE_ADS_* settings).");
  const g = config.ads.google;
  type GR = { campaign: { id: string; name: string; status: string; startDateTime?: string; endDateTime?: string; startDate?: string; endDate?: string }; metrics?: { impressions?: string; clicks?: string; conversions?: number; costMicros?: string } };
  const results: GR[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < 10; i++) {
    const res = await fetch(`https://googleads.googleapis.com/${g.apiVersion}/customers/${g.customerId}/googleAds:search`, {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${await accessToken()}`, "developer-token": g.developerToken!, "Content-Type": "application/json",
        ...(g.loginCustomerId ? { "login-customer-id": g.loginCustomerId } : {}),
      },
      body: JSON.stringify({
        query: "SELECT campaign.id, campaign.name, campaign.status, campaign.start_date_time, campaign.end_date_time, metrics.impressions, metrics.clicks, metrics.conversions, metrics.cost_micros FROM campaign WHERE campaign.status != 'REMOVED'",
        ...(pageToken ? { pageToken } : {}),
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { results?: GR[]; nextPageToken?: string; error?: { message?: string } };
    if (!res.ok) throw new Error(`Google Ads HTTP ${res.status}: ${json.error?.message ?? "request failed"}`.slice(0, 300));
    results.push(...(json.results ?? []));
    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }
  return results.map(x => {
    const start = day(x.campaign.startDateTime ?? x.campaign.startDate);
    const end = day(x.campaign.endDateTime ?? x.campaign.endDate);
    const status = end && end < today() ? "ended" : start && start > today() ? "scheduled" : x.campaign.status === "ENABLED" ? "running" : "paused";
    return {
      id: String(x.campaign.id), name: x.campaign.name, status, start, end,
      reach: Number(x.metrics?.impressions ?? 0), clicks: Number(x.metrics?.clicks ?? 0),
      leads: Math.round(Number(x.metrics?.conversions ?? 0)), spend: Number(x.metrics?.costMicros ?? 0) / 1e6,
    };
  });
}
