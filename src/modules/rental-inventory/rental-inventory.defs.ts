// Rental availability rules shared by the service and the tests (was convex/rentalInventoryDefs.ts).

/** A manual "Refresh" / new building may read a site again after this long. The hourly cron ignores it. */
export const MANUAL_REFRESH_MS = 2 * 60_000;
/** Data older than this shows "Needs recheck" (the cron runs hourly, so this allows one missed run). */
export const STALE_AFTER_MS = 2 * 60 * 60_000;
/** A read still marked running after this long counts as timed out. */
export const WORK_TIMEOUT_MS = 90_000;
export const MAX_BUILDINGS = 100;
export const MAX_UNITS = 200;

export type Connector = { url: string; format: "nema" };

// This is a code-reviewed connector registry, not a user-editable URL allowlist.
// Always fetch connector.url (a fixed string), never the website entered by an agent.
// Enable new connectors only after verifying access, terms and unit-level semantics.
const NEMA: Connector = { url: "https://www.rentnemachicago.com/availability", format: "nema" };

export function connectorFor(website: string): Connector | null {
  let url: URL;
  try {
    url = new URL(website);
  } catch {
    return null;
  }
  if (
    ["www.rentnemachicago.com", "rentnemachicago.com"].includes(url.hostname) &&
    ["", "/availability"].includes(url.pathname.replace(/\/+$/, ""))
  ) return NEMA;
  return null;
}

/** A public https web address (no local hosts, logins or ports), without its #hash and ?query; null if not. */
export function cleanWebsite(input: string): string | null {
  const value = input.trim();
  if (value.length > 700 || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`);
    if (
      url.protocol !== "https:" || url.username || url.password || url.port ||
      !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,24}$/.test(url.hostname) ||
      /\.(?:local|internal|localhost|test|invalid|example|onion|lan|home)$/i.test(url.hostname)
    ) return null;
    url.hash = "";
    url.search = "";
    return connectorFor(url.href)?.url ?? url.href;
  } catch {
    return null;
  }
}

export function websiteKey(website: string): string {
  const url = new URL(website);
  return url.hostname.replace(/^www\./, "") + url.pathname.replace(/\/+$/, "");
}
