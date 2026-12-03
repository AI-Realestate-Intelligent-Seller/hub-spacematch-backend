// "Studio" transitions ffmpeg's xfade can't draw (burn, fire, page turn, spin, heart, glitch…). Only the overlap is
// rendered: the outgoing part's last frames (A) and the incoming part's first frames (B) are drawn together on a
// Canvas2D page in the sandboxed browser, one frame per step of progress, and come back as JPEG frames. Effects are
// seeded, so the same cut always renders the same way. A per-pixel ffmpeg expression was tried first: ~27 s for a
// 0.6 s transition at 1080x1920, so it is not used.
import { withBrowserPage } from "../cma-builder/providers/browser/browser-pool.js";

export const STUDIO_TRANSITIONS = ["burn", "fire", "blinds", "bloom", "collage", "exchange", "pageturn", "drops", "glitch", "glitchreveal", "zoomout", "spin", "heart"] as const;
export type StudioTransition = (typeof STUDIO_TRANSITIONS)[number];
export const isStudioTransition = (t: string): t is StudioTransition => (STUDIO_TRANSITIONS as readonly string[]).includes(t);

/** The page: `window.setup(a, b, type, w, h)` loads the frames, `window.frame(i)` draws frame i and returns a JPEG data URL. */
const PAGE = String.raw`<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000}</style></head><body><canvas id="c"></canvas><script>
let A = [], B = [], T = "", W = 0, H = 0, N = 0, ctx, noise, tmp, tctx, low, lctx;
const ease = p => p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
const canvas = (w = W, h = H) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
// Smooth value noise (3 octaves) on a low-res grid, values 0..1.
function makeNoise(gw, gh, seed) {
  const r = rng(seed), out = new Float32Array(gw * gh);
  for (const [cells, weight] of [[6, 0.55], [14, 0.3], [32, 0.15]]) {
    const cw = cells, ch = Math.round(cells * gh / gw), g = [];
    for (let i = 0; i < (cw + 2) * (ch + 2); i++) g.push(r());
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const fx = x / gw * cw, fy = y / gh * ch, ix = Math.floor(fx), iy = Math.floor(fy), tx = smooth(0, 1, fx - ix), ty = smooth(0, 1, fy - iy);
      const at = (a, b) => g[(iy + b) * (cw + 2) + ix + a];
      out[y * gw + x] += weight * ((at(0, 0) * (1 - tx) + at(1, 0) * tx) * (1 - ty) + (at(0, 1) * (1 - tx) + at(1, 1) * tx) * ty);
    }
  }
  return out;
}
window.setup = async (a, b, type, w, h) => {
  [A, B] = await Promise.all([Promise.all(a.map(load)), Promise.all(b.map(load))]);
  T = type; W = w; H = h; N = A.length;
  const c = document.getElementById("c"); c.width = W; c.height = H; ctx = c.getContext("2d");
  tmp = canvas(); tctx = tmp.getContext("2d");
  low = canvas(108, 192); lctx = low.getContext("2d");
  noise = makeNoise(108, 192, 7);
};
const cover = (g, img, s = 1, alpha = 1) => { g.save(); g.globalAlpha = alpha; g.translate(W / 2, H / 2); g.scale(s, s); g.drawImage(img, -W / 2, -H / 2, W, H); g.restore(); };
// A masked by the low-res alpha field f(x, y) (0..1, x/y in 0..1), drawn over B; glow(x, y) adds coloured light at the edge.
function maskBlend(a, b, alphaAt, glowAt, blur) {
  ctx.drawImage(b, 0, 0, W, H);
  const img = lctx.createImageData(108, 192);
  for (let y = 0; y < 192; y++) for (let x = 0; x < 108; x++) { const k = (y * 108 + x) * 4; img.data[k] = img.data[k + 1] = img.data[k + 2] = 255; img.data[k + 3] = 255 * alphaAt(x, y); }
  lctx.putImageData(img, 0, 0);
  tctx.globalCompositeOperation = "source-over"; tctx.clearRect(0, 0, W, H); tctx.drawImage(a, 0, 0, W, H);
  tctx.globalCompositeOperation = "destination-in"; tctx.imageSmoothingQuality = "high"; tctx.drawImage(low, 0, 0, W, H);
  ctx.drawImage(tmp, 0, 0);
  if (!glowAt) return;
  for (let y = 0; y < 192; y++) for (let x = 0; x < 108; x++) { const k = (y * 108 + x) * 4, [r, g, bl, al] = glowAt(x, y); img.data[k] = r; img.data[k + 1] = g; img.data[k + 2] = bl; img.data[k + 3] = al; }
  lctx.putImageData(img, 0, 0);
  ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.filter = "blur(" + blur + "px)"; ctx.drawImage(low, 0, 0, W, H); ctx.restore();
}
function heartPath(cx, cy, s) {
  const p = new Path2D(); p.moveTo(cx, cy + s * 0.35);
  p.bezierCurveTo(cx - s * 0.9, cy - s * 0.25, cx - s * 0.45, cy - s * 0.95, cx, cy - s * 0.45);
  p.bezierCurveTo(cx + s * 0.45, cy - s * 0.95, cx + s * 0.9, cy - s * 0.25, cx, cy + s * 0.35); p.closePath(); return p;
}
function channels(img, dx) { // RGB split: red one way, blue the other
  tctx.globalCompositeOperation = "source-over"; tctx.fillStyle = "#000"; tctx.fillRect(0, 0, W, H);
  tctx.globalCompositeOperation = "lighter";
  for (const [color, off] of [["#ff0000", dx], ["#00ff00", 0], ["#0000ff", -dx]]) {
    const c = canvas(), g = c.getContext("2d"); g.drawImage(img, 0, 0, W, H); g.globalCompositeOperation = "multiply"; g.fillStyle = color; g.fillRect(0, 0, W, H);
    tctx.drawImage(c, off, 0);
  }
  tctx.globalCompositeOperation = "source-over"; return tmp;
}
function slices(src, r, amount) {
  let y = 0;
  while (y < H) { const h = 8 + r() * H / 14, dx = r() > 0.55 ? (r() - 0.5) * W * amount : 0; ctx.drawImage(src, 0, y, W, h, dx, y, W, h); y += h; }
}
const FX = {
  burn(p, a, b) { const t = p * 1.3 - 0.15;
    maskBlend(a, b, (x, y) => smooth(t - 0.015, t + 0.015, noise[y * 108 + x]),
      (x, y) => { const d = noise[y * 108 + x] - t, g = Math.exp(-(d * d) / 0.0012) * (p > 0.02 && p < 0.98 ? 1 : 0), ch = d > 0 && d < 0.07 ? 0.5 : 0; return [255 * g, 140 * g, 20 * g, 255 * Math.max(g, 0)]; }, 5); },
  fire(p, a, b) { const t = p * 1.45 - 0.25, shift = p * 0.35;
    const f = (x, y) => { const yy = Math.min(191, Math.floor((y / 192 + shift) * 192) % 192); return 0.62 * (y / 192) + 0.38 * noise[yy * 108 + x]; };
    maskBlend(a, b, (x, y) => 1 - smooth(1 - t - 0.02, 1 - t + 0.02, f(x, y)),
      (x, y) => { const d = f(x, y) - (1 - t), g = Math.exp(-(d * d) / 0.004) * (p > 0.02 && p < 0.98 ? 1 : 0); return [255 * g, (60 + 180 * Math.max(0, 1 - Math.abs(d) * 14)) * g, 10 * g, 255 * g]; }, 10); },
  blinds(p, a, b) { cover(ctx, a); const n = 12, h = H / n; ctx.save(); ctx.beginPath();
    for (let i = 0; i < n; i++) { const q = clamp(p * 1.35 - i * 0.03); ctx.rect(0, i * h, W, h * ease(q)); } ctx.clip(); cover(ctx, b); ctx.restore(); },
  bloom(p, a, b) { const g = Math.sin(Math.PI * p), q = smooth(0.35, 0.65, p); cover(ctx, a, 1 + 0.04 * g); cover(ctx, b, 1 + 0.04 * g, q);
    tctx.globalCompositeOperation = "source-over"; tctx.clearRect(0, 0, W, H); tctx.drawImage(ctx.canvas, 0, 0);
    ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = 0.85 * g; ctx.filter = "blur(" + (6 + 34 * g) + "px) brightness(" + (1 + 0.8 * g) + ")"; ctx.drawImage(tmp, 0, 0); ctx.restore(); },
  collage(p, a, b) { const cols = 2, rows = 3, cw = W / cols, ch = H / rows, r = rng(11), order = [0, 1, 2, 3, 4, 5].map(i => [r(), i]).sort().map(x => x[1]);
    const gap = 18 * smooth(0, 0.25, p) * (1 - smooth(0.75, 1, p));
    ctx.fillStyle = "#0b0b0b"; ctx.fillRect(0, 0, W, H);
    for (let k = 0; k < 6; k++) { const i = order.indexOf(k), cx = (k % cols) * cw, cy = Math.floor(k / cols) * ch;
      const local = clamp((p - 0.25 - i * 0.07) / 0.15), flip = Math.abs(Math.cos(Math.PI * local)), img = local < 0.5 ? a : b;
      ctx.save(); ctx.translate(cx + cw / 2, cy + ch / 2); ctx.scale(Math.max(0.02, flip), 1);
      ctx.beginPath(); ctx.roundRect(-cw / 2 + gap, -ch / 2 + gap, cw - 2 * gap, ch - 2 * gap, gap * 1.2); ctx.clip();
      ctx.drawImage(img, cx, cy, cw, ch, -cw / 2, -ch / 2, cw, ch); ctx.restore(); } },
  exchange(p, a, b) { const e = ease(p), s = 1 - 0.22 * Math.sin(Math.PI * p), step = W * s + 40;
    ctx.save(); ctx.filter = "blur(30px) brightness(0.5)"; cover(ctx, p < 0.5 ? a : b, 1.1); ctx.restore();
    for (const [img, x] of [[a, -e * step], [b, (1 - e) * step]]) { ctx.save(); ctx.translate(W / 2 + x, H / 2); ctx.scale(s, s);
      ctx.shadowColor = "rgba(0,0,0,0.5)"; ctx.shadowBlur = 40; ctx.beginPath(); ctx.roundRect(-W / 2, -H / 2, W, H, 36 * (1 - s) / 0.22); ctx.clip(); ctx.drawImage(img, -W / 2, -H / 2, W, H); ctx.restore(); } },
  pageturn(p, a, b) { cover(ctx, a); const e = ease(p), ux = -0.8, uy = -0.6, d = e * (W * 0.8 + H * 0.6 + 80), qx = W + ux * d, qy = H + uy * d, k = qx * ux + qy * uy, L = 6000, vx = -uy, vy = ux;
    const beyond = () => { ctx.beginPath(); ctx.moveTo(qx + vx * L, qy + vy * L); ctx.lineTo(qx - vx * L, qy - vy * L); ctx.lineTo(qx - vx * L - ux * L, qy - vy * L - uy * L); ctx.lineTo(qx + vx * L - ux * L, qy + vy * L - uy * L); ctx.closePath(); };
    ctx.save(); beyond(); ctx.clip(); cover(ctx, b);
    const sh = ctx.createLinearGradient(qx, qy, qx - ux * 160, qy - uy * 160); sh.addColorStop(0, "rgba(0,0,0,0.45)"); sh.addColorStop(1, "rgba(0,0,0,0)"); ctx.fillStyle = sh; ctx.fillRect(0, 0, W, H); ctx.restore();
    ctx.save(); ctx.setTransform(1 - 2 * ux * ux, -2 * ux * uy, -2 * ux * uy, 1 - 2 * uy * uy, 2 * k * ux, 2 * k * uy);
    ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip(); beyond(); ctx.clip(); ctx.drawImage(a, 0, 0, W, H);
    ctx.fillStyle = "rgba(245,242,235,0.72)"; ctx.fillRect(0, 0, W, H);
    const lit = ctx.createLinearGradient(qx, qy, qx - ux * 220, qy - uy * 220); lit.addColorStop(0, "rgba(0,0,0,0.25)"); lit.addColorStop(1, "rgba(255,255,255,0)"); ctx.fillStyle = lit; ctx.fillRect(-W, -H, 3 * W, 3 * H); ctx.restore(); },
  drops(p, a, b) { cover(ctx, a); const r = rng(5), R = Math.hypot(W, H);
    const drops = Array.from({ length: 7 }, (_, i) => ({ x: (0.15 + 0.7 * r()) * W, y: (0.12 + 0.76 * r()) * H, s: i === 0 ? 0 : 0.08 + r() * 0.4 }));
    ctx.save(); ctx.beginPath(); for (const d of drops) { const q = clamp((p - d.s) / (1 - d.s)); if (q > 0) ctx.moveTo(d.x + R * 0.7 * Math.pow(q, 1.3), d.y), ctx.arc(d.x, d.y, R * 0.7 * Math.pow(q, 1.3), 0, 2 * Math.PI); }
    ctx.clip(); cover(ctx, b, 1 + 0.06 * (1 - p)); ctx.restore();
    ctx.save(); ctx.filter = "blur(4px)"; ctx.lineWidth = 14; for (const d of drops) { const q = clamp((p - d.s) / (1 - d.s)); if (q > 0 && q < 1) { ctx.strokeStyle = "rgba(255,255,255," + 0.45 * (1 - q) + ")"; ctx.beginPath(); ctx.arc(d.x, d.y, R * 0.7 * Math.pow(q, 1.3), 0, 2 * Math.PI); ctx.stroke(); } } ctx.restore(); },
  glitch(p, a, b, i) { const g = Math.sin(Math.PI * p), r = rng(100 + i), flick = r() < 0.25 * g, img = (p < 0.5) !== flick ? a : b;
    const src = channels(img, 26 * g); ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H); slices(src, r, 0.22 * g);
    ctx.fillStyle = "rgba(255,255,255,0.12)"; for (let n = 0; n < 6 * g; n++) ctx.fillRect(0, r() * H, W, 2 + r() * 5); },
  glitchreveal(p, a, b, i) { const r = rng(200 + i), g = Math.sin(Math.PI * p), n = 24, h = H / n;
    cover(ctx, a); const src = channels(b, 14 * g);
    for (let k = 0; k < n; k++) { const jitter = rng(300 + k)() * 0.25; if (k / n < p * 1.3 - jitter) { const dx = r() > 0.6 ? (r() - 0.5) * W * 0.18 * g : 0; ctx.drawImage(src, 0, k * h, W, h + 1, dx, k * h, W, h + 1); } } },
  zoomout(p, a, b) { const e = ease(p); ctx.save(); ctx.filter = "blur(" + 10 * Math.sin(Math.PI * p) + "px)"; cover(ctx, b, 1.45 - 0.45 * e); ctx.restore();
    ctx.save(); ctx.globalAlpha = 1 - smooth(0.2, 0.85, p); cover(ctx, a, 1 - 0.4 * e); ctx.restore(); },
  spin(p, a, b) { const th = 2 * Math.PI * ease(p), z = Math.abs(Math.cos(th)) + (H / W) * Math.abs(Math.sin(th));
    ctx.save(); ctx.filter = "blur(" + 14 * Math.sin(Math.PI * p) + "px)"; ctx.translate(W / 2, H / 2); ctx.rotate(th); ctx.scale(z, z);
    ctx.drawImage(a, -W / 2, -H / 2, W, H); ctx.globalAlpha = smooth(0.42, 0.58, p); ctx.drawImage(b, -W / 2, -H / 2, W, H); ctx.restore(); },
  heart(p, a, b) { cover(ctx, a); const s = Math.pow(ease(p), 1.4) * W * 3.2, path = heartPath(W / 2, H * 0.5 + s * 0.05, s);
    ctx.save(); ctx.clip(path); cover(ctx, b); ctx.restore();
    if (p < 0.95) { ctx.save(); ctx.filter = "blur(6px)"; ctx.lineWidth = 16; ctx.strokeStyle = "rgba(255,120,160,0.7)"; ctx.stroke(path); ctx.restore(); } },
};
window.frame = i => { const p = N > 1 ? i / (N - 1) : 1; ctx.save(); ctx.clearRect(0, 0, W, H); FX[T](p, A[i], B[i], i); ctx.restore(); return ctx.canvas.toDataURL("image/jpeg", 0.92); };
</script></body></html>`;

/**
 * Renders a studio transition. a = the outgoing part's last frames, b = the incoming part's first frames (same count,
 * JPEG). Returns the mixed frames as JPEG buffers.
 */
export async function renderStudioTransition(type: StudioTransition, a: Buffer[], b: Buffer[], size: { width: number; height: number }, signal: AbortSignal): Promise<Buffer[]> {
  if (a.length !== b.length || !a.length) throw new Error("A studio transition needs the same number of frames from both parts.");
  const url = (x: Buffer) => `data:image/jpeg;base64,${x.toString("base64")}`;
  return withBrowserPage({ allowedHosts: [], timeoutMs: 180_000, signal, label: "Reel transition" }, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 320 });
    await page.setContent(PAGE, { waitUntil: "load" });
    await page.evaluate(([fa, fb, t, w, h]) => (window as unknown as { setup: (...x: unknown[]) => Promise<void> }).setup(fa, fb, t, w, h),
      [a.map(url), b.map(url), type, size.width, size.height] as const);
    const out: Buffer[] = [];
    for (let i = 0; i < a.length; i++) {
      const data = await page.evaluate(n => (window as unknown as { frame: (n: number) => string }).frame(n), i);
      out.push(Buffer.from(data.slice(data.indexOf(",") + 1), "base64"));
    }
    return out;
  });
}
