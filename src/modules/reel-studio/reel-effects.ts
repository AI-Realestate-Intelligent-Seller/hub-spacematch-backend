// Effects the AI editor adds when the operator's notes ask for them: zooms, transitions, custom animated graphics,
// music, sound effects and clean-up. The planner returns them in SOURCE clip time (reel.model.ts EditEffects);
// this file checks them, maps them onto the cut, and builds the ffmpeg pieces. Graphics are HTML/CSS scenes the
// AI writes, filmed frame by frame in the worker's locked-down Chromium (no network, no scripts) as transparent PNGs.
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { withBrowserPage } from "../cma-builder/providers/browser/browser-pool.js";
import { fontFaceCss } from "./reel-fonts.js";
import { type CardStyle, type EditEffects, type EditSegment, type Transition, TRANSITIONS, type ZoomFocus } from "./reel.model.js";

export const FPS = 30;
const assets = (rel: string) => fileURLToPath(new URL(`../../../reel-assets/${rel}`, import.meta.url));

/** Bundled sound effects (synthesized: reel-assets/sfx/make-sfx.sh). */
export const SOUNDS: Record<string, string> = {
  whoosh: "airy whoosh for transitions and things flying in",
  swipe: "short fast swipe for quick slides and match cuts",
  pop: "bubbly pop for a graphic or word appearing",
  click: "UI click for a button press or a second card",
  tap: "light tap for a finger tap on a screen",
  chime: "soft bright chime for a reveal or success",
  ding: "single notification ding for a confirmation",
  impact: "low punchy hit for emphasis on a key word",
  riser: "rising tone that builds into a reveal",
};

type Track = { id: string; file: string; mood: string; title?: string; source?: string; license?: string };
/** Licensed music tracks (reel-assets/music/manifest.json; REEL_MUSIC_DIR overrides the folder). Read on each call. */
export function musicLibrary(): { dir: string; tracks: Track[] } {
  const dir = process.env.REEL_MUSIC_DIR ?? assets("music");
  try {
    const parsed = z.object({ tracks: z.array(z.object({ id: z.string(), file: z.string(), mood: z.string(), title: z.string().optional(), source: z.string().optional(), license: z.string().optional() })) })
      .parse(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")));
    return { dir, tracks: parsed.tracks.filter(t => existsSync(join(dir, t.file))) };
  } catch {
    return { dir, tracks: [] };
  }
}

export const NO_EFFECTS: EditEffects = { zooms: [], transitions: [], graphics: [], music: { mood: "none", volume: 0.15 }, sfx: [], cleanup: false };

/** JSON schema the planner fills (strict mode: every field required; empty arrays / mood "none" when unused). */
export function effectsJsonSchema(moods: string[]) {
  const num = { type: "number" } as const;
  const int = { type: "integer" } as const;
  return {
    type: "object", additionalProperties: false, required: ["zooms", "transitions", "graphics", "music", "sfx", "cleanup"],
    properties: {
      zooms: { type: "array", items: { type: "object", additionalProperties: false, required: ["clip", "start", "end", "scale", "style"],
        properties: { clip: int, start: num, end: num, scale: num, style: { type: "string", enum: ["push", "punch"] } } } },
      transitions: { type: "array", items: { type: "object", additionalProperties: false, required: ["after", "type", "duration"],
        properties: { after: int, type: { type: "string", enum: [...TRANSITIONS] }, duration: num } } },
      graphics: { type: "array", items: { type: "object", additionalProperties: false, required: ["clip", "start", "end", "label", "html"],
        properties: { clip: int, start: num, end: num, label: { type: "string" }, html: { type: "string" } } } },
      music: { type: "object", additionalProperties: false, required: ["mood", "volume"], properties: { mood: { type: "string", enum: ["none", ...moods] }, volume: num } },
      sfx: { type: "array", items: { type: "object", additionalProperties: false, required: ["clip", "at", "sound"],
        properties: { clip: int, at: num, sound: { type: "string", enum: Object.keys(SOUNDS) } } } },
      cleanup: { type: "boolean" },
    },
  };
}

/** Lenient parse of what the planner returned: anything malformed becomes "no effect" rather than failing the order. */
export function parseEffects(raw: unknown): EditEffects {
  const source = { source: z.enum(["pick", "ai"]).optional().catch(undefined) };
  const r = z.object({
    zooms: z.array(z.object({ clip: z.number().int(), start: z.number(), end: z.number(), scale: z.number(), style: z.enum(["push", "punch"]), focus: z.enum(ZOOM_FOCUS).optional().catch(undefined), ...source })).catch([]),
    transitions: z.array(z.object({ after: z.number().int(), type: z.enum(TRANSITIONS), duration: z.number(), ...source })).catch([]),
    graphics: z.array(z.object({
      clip: z.number().int(), start: z.number(), end: z.number(), label: z.string(), html: z.string(), ...source,
      template: z.string().optional(), animation: z.enum(["in-up", "in-left", "in-right", "pop"]).optional().catch(undefined),
      fields: z.record(z.string(), z.string()).optional().catch(undefined),
      style: z.object({ font: z.string(), bg: z.string(), accent: z.string(), text: z.string(), position: z.string(), exit: z.string() }).partial().optional().catch(undefined) as z.ZodType<CardStyle | undefined>,
    })).catch([]),
    music: z.object({ mood: z.string(), volume: z.number() }).catch(NO_EFFECTS.music),
    sfx: z.array(z.object({ clip: z.number().int(), at: z.number(), sound: z.string(), volume: z.number().optional().catch(undefined), ...source })).catch([]),
    cleanup: z.boolean().catch(false),
    media: z.array(z.object({
      clip: z.number().int(), start: z.number(), end: z.number(), asset: z.string().regex(/^hub:[\w-]+$/), fit: z.enum(["cover", "contain"]).catch("cover"),
      motion: z.enum(["kenburns", "none"]).catch("kenburns"), label: z.string().catch("Photo or clip"), ...source,
    })).optional().catch(undefined),
  }).safeParse(raw ?? {});
  return r.success ? r.data : NO_EFFECTS;
}

/** Strips anything that could run code or load from the network; the browser blocks the network as well. */
export function sanitizeScene(html: string): string {
  return html
    .slice(0, 30_000)
    .replace(/<script[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script[^>]*>/gi, "")
    .replace(/<(iframe|object|embed|link|meta|base|form)[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/url\(\s*['"]?\s*(https?:|\/\/)[^)]*\)/gi, "none");
}

export type MappedEffects = {
  /** Transition after each segment (null = straight cut), length = segments - 1. */
  joins: ({ type: Transition; duration: number } | null)[];
  /** Where each segment starts in the finished cut (transitions overlap, so later segments start earlier). */
  outStarts: number[];
  runningTime: number;
  zooms: Map<number, { a: number; b: number; scale: number; style: "push" | "punch"; focus?: ZoomFocus }[]>;
  graphics: { start: number; end: number; label: string; html: string }[];
  sfx: { at: number; sound: string; volume?: number }[];
  /** The agent's photos/clips on the reel's clock. */
  media: { start: number; end: number; asset: string; fit: "cover" | "contain"; motion: "kenburns" | "none" }[];
  music: { file: string; volume: number; mood: string } | null;
  cleanup: boolean;
  notes: string[];
};

/** Checks the effects against the cut and maps source times onto it. Out-of-range effects are dropped, never fatal. */
export function mapEffects(effects: EditEffects, segments: EditSegment[]): MappedEffects {
  const notes: string[] = [];
  const lens = segments.map(s => s.end - s.start);
  const joins: MappedEffects["joins"] = segments.slice(1).map(() => null);
  for (const t of effects.transitions) {
    if (t.after < 0 || t.after >= segments.length - 1 || joins[t.after]) continue;
    const room = Math.min(lens[t.after]!, lens[t.after + 1]!) * 0.45;
    const wanted = Math.min(Math.max(t.duration, 0.2), 1.2);
    const duration = Math.min(wanted, room);
    // Only the agent's picks get a note; the AI's own transitions adapt silently.
    const said = t.source === "pick";
    if (duration < 0.15) {
      if (said) notes.push(`A ${t.type} transition was skipped: a part next to it is too short (${Math.min(lens[t.after]!, lens[t.after + 1]!).toFixed(1)} s).`);
      continue;
    }
    if (said && wanted - duration > 0.05) notes.push(`A ${t.type} transition was shortened to ${duration.toFixed(1)} s because a part next to it is only ${Math.min(lens[t.after]!, lens[t.after + 1]!).toFixed(1)} s long.`);
    joins[t.after] = { type: t.type, duration: Math.round(duration * 100) / 100 };
  }
  const outStarts: number[] = [];
  let at = 0;
  for (const [k, len] of lens.entries()) {
    outStarts.push(at);
    at += len - (joins[k]?.duration ?? 0);
  }
  const runningTime = at;
  /** Source (clip, t) → time in the cut, or null when that moment was cut out. */
  const toOut = (clip: number, t: number) => {
    const k = segments.findIndex(s => s.clip === clip && t >= s.start - 0.05 && t <= s.end + 0.05);
    return k < 0 ? null : { k, out: outStarts[k]! + Math.min(Math.max(t - segments[k]!.start, 0), lens[k]!) };
  };

  const zooms: MappedEffects["zooms"] = new Map();
  for (const z0 of effects.zooms) {
    const hit = toOut(z0.clip, z0.start);
    if (!hit) continue;
    const s = segments[hit.k]!;
    const a = Math.max(0, z0.start - s.start);
    const b = Math.min(lens[hit.k]!, Math.max(a + 0.2, z0.end - s.start));
    const list = zooms.get(hit.k) ?? [];
    list.push({ a, b, scale: Math.min(Math.max(z0.scale, 1.03), 1.5), style: z0.style, ...(z0.focus ? { focus: z0.focus } : {}) });
    zooms.set(hit.k, list);
  }

  const graphics: MappedEffects["graphics"] = [];
  for (const g of effects.graphics.slice(0, 10)) {
    const hit = toOut(g.clip, g.start);
    if (!hit || !g.html.trim()) continue;
    const start = Math.round(hit.out * 100) / 100;
    const end = Math.min(runningTime, start + Math.min(Math.max(g.end - g.start, 0.8), 8));
    if (end - start >= 0.5) graphics.push({ start, end, label: g.label.slice(0, 80) || "graphic", html: sanitizeScene(g.html) });
  }

  const media: MappedEffects["media"] = [];
  for (const m of (effects.media ?? []).slice(0, 12)) {
    const hit = toOut(m.clip, m.start);
    if (!hit) continue;
    const start = Math.round(hit.out * 100) / 100;
    const end = Math.round(Math.min(runningTime, start + Math.min(Math.max(m.end - m.start, 0.5), 15)) * 100) / 100;
    if (end - start >= 0.5) media.push({ start, end, asset: m.asset, fit: m.fit, motion: m.motion });
  }

  const sfx: MappedEffects["sfx"] = [];
  for (const e of effects.sfx.slice(0, 30)) {
    const hit = toOut(e.clip, e.at);
    if (hit && SOUNDS[e.sound]) sfx.push({ at: Math.round(hit.out * 100) / 100, sound: e.sound, ...(e.volume !== undefined ? { volume: Math.min(Math.max(e.volume, 0.1), 2) } : {}) });
  }

  let music: MappedEffects["music"] = null;
  if (effects.music.mood !== "none") {
    const lib = musicLibrary();
    const pick = lib.tracks.filter(t => t.mood === effects.music.mood);
    const track = pick[Math.floor(Math.random() * pick.length)] ?? lib.tracks[0];
    if (track) music = { file: join(lib.dir, track.file), volume: Math.min(Math.max(effects.music.volume, 0.05), 0.4), mood: track.mood };
    else notes.push("Music was requested, but the music library has no tracks yet.");
  }
  return { joins, outStarts, runningTime, zooms, graphics, sfx, media, music, cleanup: effects.cleanup, notes };
}

/**
 * Zoom for one segment (after framing to 1080x1920): upscaled 2x first so slow push-ins don't jitter.
 * push = eases from 1 to scale over [a, b] and holds; punch = jumps to scale for [a, b].
 */
export const ZOOM_FOCUS = ["center", "top", "bottom", "left", "right"] as const;
/** zoompan x/y for a focus point: where the zoom closes in (center = middle of the frame). */
const FOCUS_XY: Record<ZoomFocus, [string, string]> = {
  center: ["iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"], top: ["iw/2-(iw/zoom/2)", "0"], bottom: ["iw/2-(iw/zoom/2)", "ih-ih/zoom"],
  left: ["0", "ih/2-(ih/zoom/2)"], right: ["iw-iw/zoom", "ih/2-(ih/zoom/2)"],
};
export function zoomFilter(list: { a: number; b: number; scale: number; style: "push" | "punch"; focus?: ZoomFocus }[] | undefined): string {
  if (!list?.length) return "";
  let z = "1";
  for (const { a, b, scale, style } of [...list].sort((x, y) => x.a - y.a)) {
    const ramp = style === "push" ? `1+${(scale - 1).toFixed(3)}*min(1,max(0,(it-${a.toFixed(2)})/${Math.max(0.2, b - a).toFixed(2)}))` : scale.toFixed(3);
    const until = style === "push" ? "1e9" : b.toFixed(2);
    z = `if(between(it,${a.toFixed(2)},${until}),${ramp},${z})`;
  }
  // One focus per part: the first zoom's (a part rarely has two zooms).
  const [x, y] = FOCUS_XY[[...list].sort((p, q) => p.a - q.a)[0]!.focus ?? "center"];
  return `,scale=2160:3840:flags=bicubic,zoompan=z='${z}':d=1:x='${x}':y='${y}':s=1080x1920:fps=${FPS}`;
}

/**
 * ffmpeg filter graph joining segment files with xfade/acrossfade where the plan asks, plain concat elsewhere.
 * studio: join index → input index of a pre-rendered overlap clip (studio transitions): part 1 plays up to the
 * overlap, then the clip, then part 2 from the end of the overlap, so the running time matches xfade.
 */
/** A studio transition is whole frames long. */
export const studioSeconds = (d: number) => Math.max(2, Math.round(d * FPS)) / FPS;

export function joinGraph(durations: number[], joins: MappedEffects["joins"], studio: Map<number, number> = new Map()): { graph: string; video: string; audio: string } {
  const parts = durations.map((_, k) => `[${k}:v]fps=${FPS},settb=AVTB,format=yuv420p[iv${k}];[${k}:a]aresample=48000,aformat=channel_layouts=stereo[ia${k}]`);
  let v = "[iv0]", a = "[ia0]", len = durations[0]!;
  for (let k = 0; k < durations.length - 1; k++) {
    const t = joins[k];
    const nv = `[iv${k + 1}]`, na = `[ia${k + 1}]`;
    const clip = studio.get(k);
    if (t && clip !== undefined) {
      const d = studioSeconds(t.duration);
      parts.push(`${v}trim=end=${(len - d).toFixed(3)},setpts=PTS-STARTPTS[pa${k}];${nv}trim=start=${d.toFixed(3)},setpts=PTS-STARTPTS[pb${k}];`
        + `[${clip}:v]fps=${FPS},settb=AVTB,format=yuv420p,setpts=PTS-STARTPTS[tv${k}];[pa${k}][tv${k}][pb${k}]concat=n=3:v=1:a=0,settb=AVTB[jv${k}]`);
      parts.push(`${a}${na}acrossfade=d=${d}[ja${k}]`);
      len += durations[k + 1]! - d;
    } else if (t) {
      parts.push(`${v}${nv}xfade=transition=${t.type}:duration=${t.duration}:offset=${Math.max(0, len - t.duration).toFixed(3)},settb=AVTB[jv${k}]`);
      parts.push(`${a}${na}acrossfade=d=${t.duration}[ja${k}]`);
      len += durations[k + 1]! - t.duration;
    } else {
      parts.push(`${v}${a}${nv}${na}concat=n=2:v=1:a=1[cv${k}][ca${k}];[cv${k}]settb=AVTB[jv${k}];[ca${k}]anull[ja${k}]`);
      len += durations[k + 1]!;
    }
    v = `[jv${k}]`;
    a = `[ja${k}]`;
  }
  return { graph: parts.join(";"), video: v, audio: a };
}

/**
 * Design kit every scene gets, so AI-written graphics look consistent and polished: brand colours as CSS variables,
 * ready-made card / lower-third / title / step / pill styles, and entrance + exit animations timed to the graphic's
 * duration (--dur). The planner is told these class names (see reel-render.ts instructions).
 */
export function designKit(palette: { bg: string; accent: string; text: string }, seconds: number): string {
  return `
:root{--bg:${palette.bg};--accent:${palette.accent};--text:${palette.text};--dur:${seconds.toFixed(2)}s;--out:${Math.max(0.3, seconds - 0.45).toFixed(2)}s}
html,body{margin:0;padding:0;width:1080px;height:1920px;overflow:hidden;background:transparent}
*{box-sizing:border-box}
body{font-family:'DejaVu Sans',Arial,sans-serif;color:var(--text);position:relative;-webkit-font-smoothing:antialiased}
.card{position:absolute;background:color-mix(in srgb,var(--bg) 88%,transparent);border:3px solid color-mix(in srgb,var(--accent) 70%,transparent);border-radius:40px;padding:40px 48px;box-shadow:0 24px 60px rgba(0,0,0,.45)}
.card.light{background:rgba(255,255,255,.96);color:#111;border-color:transparent}
.lower-third{position:absolute;left:60px;padding:26px 40px 26px 34px;background:var(--bg);border-left:14px solid var(--accent);border-radius:18px;box-shadow:0 18px 40px rgba(0,0,0,.4)}
.lower-third .name{font-size:54px;font-weight:800;line-height:1.1}
.lower-third .role{font-size:36px;color:var(--accent);font-weight:700;margin-top:6px}
.title{font-size:84px;font-weight:900;line-height:1.05;letter-spacing:-1px}
.big{font-size:64px;font-weight:800;line-height:1.1}
.body{font-size:44px;font-weight:600;line-height:1.25}
.small{font-size:34px;font-weight:600;opacity:.85}
.accent{color:var(--accent)}
.pill{display:inline-block;padding:14px 30px;border-radius:999px;background:var(--accent);color:var(--bg);font-size:38px;font-weight:800}
.row{display:flex;align-items:center;gap:28px}
.steps{display:flex;align-items:center;gap:18px;font-size:50px;font-weight:800}
.steps .arrow{color:var(--accent)}
.icon{width:96px;height:96px;border-radius:26px;background:var(--accent);display:flex;align-items:center;justify-content:center;flex:none}
.bar{height:16px;border-radius:999px;background:rgba(255,255,255,.18);overflow:hidden}
.bar>i{display:block;height:100%;background:var(--accent);animation:fill 1.6s ease-out .3s both}
@keyframes fill{from{width:0}to{width:100%}}
@keyframes inUp{from{opacity:0;transform:translateY(70px) scale(.96)}to{opacity:1;transform:none}}
@keyframes inLeft{from{opacity:0;transform:translateX(-120px)}to{opacity:1;transform:none}}
@keyframes inRight{from{opacity:0;transform:translateX(120px)}to{opacity:1;transform:none}}
@keyframes pop{0%{opacity:0;transform:scale(.6)}70%{opacity:1;transform:scale(1.06)}100%{transform:scale(1)}}
@keyframes outFade{to{opacity:0;transform:translateY(-30px)}}
@keyframes outSlide{to{opacity:0;transform:translateY(90px)}}
@keyframes outPop{to{opacity:0;transform:scale(.5)}}
@keyframes outNone{to{}}
@property --num{syntax:'<integer>';initial-value:0;inherits:false}
@keyframes countUp{from{--num:0}to{--num:var(--target)}}
.stat{font-size:120px;font-weight:900;line-height:1}
.count{animation:countUp 1.4s cubic-bezier(.2,.8,.3,1) .2s both;counter-reset:num var(--num)}
.count::after{content:counter(num)}
.kinetic{font-size:96px;font-weight:900;line-height:1.1;text-shadow:0 6px 24px rgba(0,0,0,.55)}
.kw{display:inline-block}
.shine-wrap{position:relative;display:inline-block;overflow:hidden}
.shine{position:absolute;inset:0;background:linear-gradient(100deg,transparent 30%,rgba(255,255,255,.75) 50%,transparent 70%);animation:shine 1.2s ease-in-out .5s both}
@keyframes shine{from{transform:translateX(-120%)}to{transform:translateX(120%)}}
.avatar{width:96px;height:96px;border-radius:50%;background:var(--accent);color:var(--bg);display:flex;align-items:center;justify-content:center;font-size:40px;font-weight:900;flex:none}
.likes{display:inline-block;font-size:40px;font-weight:800;color:#e0245e}
.badge{font-size:52px;padding:20px 48px;animation:pulse 1.1s ease-in-out infinite}
.bounce{font-size:80px;color:var(--accent);margin-top:10px;animation:bounce .9s ease-in-out infinite}
@keyframes pulse{50%{transform:scale(1.07)}}
@keyframes bounce{50%{transform:translateY(18px)}}
.in-up{animation:inUp .55s cubic-bezier(.2,.9,.3,1.2) both,var(--exit,outFade) .4s ease-in var(--out) both}
.in-left{animation:inLeft .5s cubic-bezier(.2,.9,.3,1) both,var(--exit,outFade) .4s ease-in var(--out) both}
.in-right{animation:inRight .5s cubic-bezier(.2,.9,.3,1) both,var(--exit,outFade) .4s ease-in var(--out) both}
.pop{animation:pop .5s cubic-bezier(.2,.9,.3,1.3) both,var(--exit,outFade) .4s ease-in var(--out) both}
.d1{animation-delay:.25s,var(--out)}.d2{animation-delay:.5s,var(--out)}.d3{animation-delay:.75s,var(--out)}.d4{animation-delay:1s,var(--out)}`;
}

/** Films one HTML/CSS scene as transparent PNG frames (f00001.png …) by stepping its CSS animations. */
export async function renderGraphic(html: string, seconds: number, outDir: string, signal: AbortSignal, palette = { bg: "#0A0A0A", accent: "#C9A15A", text: "#FFFFFF" }): Promise<number> {
  await mkdir(outDir, { recursive: true });
  const frames = Math.max(1, Math.round(seconds * FPS));
  const page = `<!doctype html><html><head><meta charset="utf-8"><style>${fontFaceCss(html)}
${designKit(palette, seconds)}</style></head><body>${html}</body></html>`;
  await withBrowserPage({ allowedHosts: [], timeoutMs: 180_000, signal, label: "Reel graphic" }, async ({ page: p }) => {
    await p.setViewportSize({ width: 1080, height: 1920 });
    await p.setContent(page, { waitUntil: "load" });
    await p.evaluate(() => document.fonts.ready.then(() => undefined));
    for (let f = 0; f < frames; f++) {
      await p.evaluate(ms => {
        for (const anim of document.getAnimations()) {
          anim.pause();
          anim.currentTime = ms;
        }
      }, (f * 1000) / FPS);
      await p.screenshot({ path: join(outDir, `f${String(f + 1).padStart(5, "0")}.png`), omitBackground: true, type: "png" });
    }
  });
  return frames;
}
