// MLS Grid Web API v2 (RESO), READ-ONLY: the licensed MRED feed. Off until MLS_GRID_TOKEN is set.
// Docs: docs.mlsgrid.com. Limits: 2 requests a second, 5,000 rows a page; going over suspends the token, so we go slower.
import { setTimeout as sleep } from "node:timers/promises";
import { config } from "../../config/index.js";

export type MlsRecord = Record<string, unknown>;
const PAUSE_MS = 700;
const PAGE = 1000;

/** Every home changed since `since`, page by page. Records MLS Grid says not to show (MlgCanView false) are left out. */
export async function* changedListings(since: Date): AsyncGenerator<MlsRecord[]> {
  if (!config.mlsGrid.isConfigured) throw new Error("MLS_GRID_TOKEN is not set");
  const filter = `OriginatingSystemName eq '${config.mlsGrid.system}' and ModificationTimestamp gt ${since.toISOString()} and PropertyType eq 'Residential'`;
  let url: string | undefined = `${config.mlsGrid.url}/Property?$filter=${encodeURIComponent(filter)}&$top=${PAGE}`;
  while (url) {
    // The token only ever goes to MLS Grid, whatever a "next page" link says.
    if (new URL(url).origin !== new URL(config.mlsGrid.url).origin) throw new Error("MLS Grid sent a next page on another site");
    const res: Response = await fetch(url, {
      headers: { Authorization: `Bearer ${config.mlsGrid.token}`, Accept: "application/json", "Accept-Encoding": "gzip" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`MLS Grid answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { value?: MlsRecord[]; "@odata.nextLink"?: string };
    if (!Array.isArray(body.value)) throw new Error("MLS Grid sent an unexpected answer");
    yield body.value.filter(r => r.MlgCanView !== false);
    url = body["@odata.nextLink"];
    if (url) await sleep(PAUSE_MS);
  }
}
