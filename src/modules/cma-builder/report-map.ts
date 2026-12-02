import { config } from "../../config/index.js";
import { esc } from "../../integrations/email/layout.js";

export type ReportMapPoint = { lat: number; lng: number; label: string };

export function mapPoint(lat: unknown, lng: unknown, label: string): ReportMapPoint | null {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 85 && Math.abs(lng) <= 180
    ? { lat, lng, label }
    : null;
}

/** The image is embedded at render time so preview, PDF and PowerPoint use the same map. */
export async function streetMap(points: ReportMapPoint[]): Promise<string | null> {
  const token = config.cmaBuilder.mapboxAccessToken;
  if (!token || !points.length) return null;
  const subject = points[0]!;
  const markers = [...points.slice(1, 25), subject].map(p => `pin-s-${p.label.toLowerCase()}+${p.label === "S" ? "0b0b0b" : "9c7433"}(${p.lng.toFixed(6)},${p.lat.toFixed(6)})`).join(",");
  const viewport = points.some(p => Math.abs(p.lat - subject.lat) > .0001 || Math.abs(p.lng - subject.lng) > .0001)
    ? "auto"
    : `${subject.lng.toFixed(6)},${subject.lat.toFixed(6)},15`;
  const query = new URLSearchParams({ access_token: token, ...(viewport === "auto" ? { padding: "42" } : {}) });
  try {
    const res = await fetch(`https://api.mapbox.com/styles/v1/mapbox/light-v11/static/${markers}/${viewport}/760x499@2x?${query}`, {
      signal: AbortSignal.timeout(2500),
      redirect: "error",
    });
    const mime = res.headers.get("Content-Type")?.split(";")[0];
    if (!res.ok || (mime !== "image/png" && mime !== "image/jpeg")) return null;
    const bytes = await res.arrayBuffer();
    return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  } catch {
    return null;
  }
}

/** Viktor's raster-tile composition, using a provider licensed for report exports. */
export async function tiledStreetMap(points: ReportMapPoint[]): Promise<string | null> {
  const template = config.cmaBuilder.mapTileUrl;
  const attribution = config.cmaBuilder.mapTileAttribution;
  if (!template || !attribution || !points.length || !["{z}", "{x}", "{y}"].every(part => template.includes(part))) return null;
  const tileOrigin = URL.canParse(template) ? new URL(template) : null;
  if (tileOrigin?.protocol !== "https:" || tileOrigin.hostname === "tile.openstreetmap.org") return null;
  const width = 760, height = 499, tileSize = 256;
  const pixels = (zoom: number) => points.map(p => {
    const world = tileSize * 2 ** zoom;
    const latitude = p.lat * Math.PI / 180;
    return { ...p, x: (p.lng + 180) / 360 * world, y: (1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2 * world };
  });
  const bounds = (pins: ReturnType<typeof pixels>) => ({
    left: Math.min(...pins.map(p => p.x)), right: Math.max(...pins.map(p => p.x)),
    top: Math.min(...pins.map(p => p.y)), bottom: Math.max(...pins.map(p => p.y)),
  });
  let zoom = 17;
  let pins = pixels(zoom);
  let box = bounds(pins);
  while (zoom > 0 && (box.right - box.left > width * .85 || box.bottom - box.top > height * .85)) {
    pins = pixels(--zoom);
    box = bounds(pins);
  }
  const x0 = (box.left + box.right - width) / 2, y0 = (box.top + box.bottom - height) / 2;
  const limit = 2 ** zoom;
  const signal = AbortSignal.timeout(2500);
  const tiles: Promise<string>[] = [];
  try {
    for (let x = Math.floor(x0 / tileSize); x * tileSize < x0 + width; x++) {
      for (let y = Math.floor(y0 / tileSize); y * tileSize < y0 + height; y++) {
        if (y < 0 || y >= limit) continue;
        const url = new URL(template.replaceAll("{z}", String(zoom)).replaceAll("{x}", String((x % limit + limit) % limit)).replaceAll("{y}", String(y)));
        tiles.push((async () => {
          const res = await fetch(url, { signal, redirect: "error", headers: { "User-Agent": "SpaceMatchCMA/1.0" } });
          const type = res.headers.get("Content-Type")?.split(";")[0];
          if (!res.ok || (type !== "image/png" && type !== "image/jpeg" && type !== "image/webp")) throw new Error("Map tile unavailable");
          const data = Buffer.from(await res.arrayBuffer()).toString("base64");
          return `<image href="data:${type};base64,${data}" x="${x * tileSize - x0}" y="${y * tileSize - y0}" width="256" height="256"/>`;
        })());
      }
    }
    const background = (await Promise.all(tiles)).join("");
    if (!background) return null;
    return `<svg class="cover-media" viewBox="0 0 ${width} ${height}" role="img" aria-label="Street map with subject and comparable sales"><rect width="${width}" height="${height}" fill="#eeeae2"/>${background}
    ${[...pins.slice(1), pins[0]!].map(p => `<g transform="translate(${p.x - x0} ${p.y - y0})"><rect x="-12" y="-12" width="24" height="24" fill="${p.label === "S" ? "#0b0b0b" : "#9c7433"}" stroke="white"/><text y="5" text-anchor="middle" fill="white" font-size="14">${esc(p.label)}</text></g>`).join("")}
    </svg><p class="caption">${esc(attribution)}</p>`;
  } catch {
    return null;
  }
}
