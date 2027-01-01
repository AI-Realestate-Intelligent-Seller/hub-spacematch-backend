// MLS Grid Web API v2 (RESO), READ-ONLY: the licensed MRED feed. Off until an admin saves the access token in
// Admin › Settings › MRED MLS (or MLS_GRID_TOKEN is set); modules/mred/mred.service.ts decides which token.
// Docs: docs.mlsgrid.com. Limits: 2 requests a second, 5,000 rows a page; going over suspends the token, so we go slower.
import { setTimeout as sleep } from "node:timers/promises";
import { config } from "../../config/index.js";

export type MlsRecord = Record<string, unknown>;
const PAUSE_MS = 700;
const PAGE = 1000;

export class MlsGridError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const propertyUrl = (filter: string, top = PAGE) => `${config.mlsGrid.url}/Property?$filter=${encodeURIComponent(filter)}&$top=${top}`;
const mine = `OriginatingSystemName eq '${config.mlsGrid.system}'`;

async function getPage(token: string, url: string) {
  // The token only ever goes to MLS Grid, whatever a "next page" link says.
  if (new URL(url).origin !== new URL(config.mlsGrid.url).origin) throw new Error("MLS Grid sent a next page on another site");
  const res: Response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Accept-Encoding": "gzip" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new MlsGridError(res.status, `MLS Grid answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { value?: MlsRecord[]; "@odata.nextLink"?: string };
  if (!Array.isArray(body.value)) throw new Error("MLS Grid sent an unexpected answer");
  return { value: body.value, next: body["@odata.nextLink"] };
}

/** Every page of a query. Records MLS Grid says not to show (MlgCanView false) are left out unless `all`. */
async function* pages(token: string, first: string, all = false): AsyncGenerator<MlsRecord[]> {
  let url: string | undefined = first;
  while (url) {
    const page = await getPage(token, url);
    yield all ? page.value : page.value.filter(r => r.MlgCanView !== false);
    url = page.next;
    if (url) await sleep(PAUSE_MS);
  }
}

/** Every home changed since `since`, page by page. */
export function changedListings(since: Date, token: string): AsyncGenerator<MlsRecord[]> {
  return pages(token, propertyUrl(`${mine} and ModificationTimestamp gt ${since.toISOString()} and PropertyType eq 'Residential'`));
}

/** Every closed sale changed since `since`, oldest change first. Includes MlgCanView false, so the copy can drop them. */
export function closedSales(since: Date, token: string): AsyncGenerator<MlsRecord[]> {
  return pages(token, propertyUrl(`${mine} and StandardStatus eq 'Closed' and ModificationTimestamp gt ${since.toISOString()}`), true);
}

/** One listing by its ListingId (as MLS Grid writes it), or null. */
export async function listingById(token: string, listingId: string): Promise<MlsRecord | null> {
  const safe = listingId.replace(/[^A-Za-z0-9]/g, "");
  const { value } = await getPage(token, propertyUrl(`${mine} and ListingId eq '${safe}'`, 1));
  return value.find(r => r.MlgCanView !== false) ?? null;
}

/** Throws unless MLS Grid accepts the token. */
export async function checkToken(token: string): Promise<void> {
  await getPage(token, propertyUrl(mine, 1));
}
