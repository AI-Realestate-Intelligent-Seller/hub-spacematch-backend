// Google Analytics 4 Data API (read-only): page views / visitors / inquiries for listing pages.
// Auth: a service account added as a Viewer on the GA property (GA_SERVICE_ACCOUNT + GA_PRIVATE_KEY).
import { config } from "../../config/index.js";
import { serviceAccountAccessToken } from "./google-service-account.js";

export type GaRow = { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] };

export const gaConfigured = () => config.ads.ga.isConfigured;

export async function gaReport(body: Record<string, unknown>): Promise<GaRow[]> {
  const { account, key, property } = config.ads.ga;
  if (!account || !key) throw new Error("Google Analytics isn't connected (GA_SERVICE_ACCOUNT / GA_PRIVATE_KEY).");
  const token = await serviceAccountAccessToken(account, key, "https://www.googleapis.com/auth/analytics.readonly");
  const { startDate, endDate, ...rest } = body as { startDate: string; endDate: string } & Record<string, unknown>;
  const metrics = ((rest.metrics as string[] | undefined) ?? []).map(name => ({ name }));
  const dimensions = ((rest.dimensions as string[] | undefined) ?? []).map(name => ({ name }));
  const res = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(property)}:runReport`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ dateRanges: [{ startDate, endDate }], metrics, ...(dimensions.length ? { dimensions } : {}), ...(rest.dimensionFilter ? { dimensionFilter: rest.dimensionFilter } : {}), limit: 10000 }),
  });
  const json = (await res.json().catch(() => ({}))) as { rows?: GaRow[]; error?: { message?: string } };
  if (!res.ok) throw new Error(`Google Analytics HTTP ${res.status}: ${json.error?.message ?? "request failed"}`.slice(0, 300));
  return json.rows ?? [];
}
