// Agent-picked effects (options.effectPicks): validation, and turning picks into exact effects once the AI has made
// the cut. Picks are placed by code, not by the AI, so what the agent chose is what renders. Everything here works in
// SOURCE clip time ({ clip, seconds }), like the planner's effects, so it stays attached to the words.
import { z } from "zod";
import { cardStyleSchema, GRAPHIC_TEMPLATES, templateHtml, TRANSITION_GROUPS, ZOOM_SCALE } from "./reel-catalog.js";
import { mapEffects, NO_EFFECTS, SOUNDS, ZOOM_FOCUS } from "./reel-effects.js";
import { sceneJoins } from "./reel-scenes.js";
import { type EditEffects, type EditSegment, type EffectPick, type Placement, type ReelOrder, type Transition, TRANSITIONS } from "./reel.model.js";

const MAX_PICKS = 20;
const MAX_GRAPHICS = 10;
const LEAD_IN = 0.3; // effects at the start of a part land just after it begins
const GAP = 0.1; // space between two cards
const TRANSITION_SECONDS = 0.5;
const ZOOM_SECONDS = 2.5;
const MEDIA_SECONDS = 3;

const placementSchema = z.discriminatedUnion("at", [
  z.object({ at: z.literal("start") }),
  z.object({ at: z.literal("end") }),
  z.object({ at: z.literal("between") }),
  z.object({
    at: z.literal("custom"), clip: z.number().int().min(0).max(50), t: z.number().finite().min(0).max(7200),
    also: z.array(z.object({ clip: z.number().int().min(0).max(50), t: z.number().finite().min(0).max(7200) })).max(10).optional(),
  }),
  z.object({ at: z.literal("ai") }),
  /** The n-th scene of the reel (1 = the opening; each new clip or shot change starts the next). */
  z.object({ at: z.literal("scene"), n: z.number().int().min(1).max(50) }),
]);
const sound = z.string().refine(s => s in SOUNDS, "Unknown sound");
const seconds = z.number().finite().min(0.8).max(8).optional();

export const effectPicksSchema = z.array(z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("transition"), style: z.enum(TRANSITIONS), placement: placementSchema, sound: sound.optional(), duration: z.number().finite().min(0.2).max(1.2).optional(),
    /** More styles to mix in after `style`: each join takes the next one. */
    mix: z.array(z.enum(TRANSITIONS)).max(30).optional(), mixOrder: z.enum(["order", "shuffle"]).optional(),
  }),
  z.object({ kind: z.literal("zoom"), style: z.enum(["push", "punch"]), strength: z.enum(["subtle", "medium", "strong"]), placement: placementSchema, seconds, focus: z.enum(ZOOM_FOCUS).optional() }),
  z.object({
    kind: z.literal("graphic"), template: z.string(), animation: z.enum(["in-up", "in-left", "in-right", "pop"]),
    fields: z.record(z.string(), z.string()), placement: placementSchema, seconds, sound: sound.optional(), style: cardStyleSchema.optional(),
  }).superRefine((g, ctx) => {
    const t = GRAPHIC_TEMPLATES.find(x => x.id === g.template);
    if (!t) return ctx.addIssue({ code: "custom", message: "Unknown graphic template" });
    if (!t.animations.includes(g.animation)) ctx.addIssue({ code: "custom", message: `${t.name} can't use that animation` });
    for (const def of t.fields) {
      if (!def.optional && !(g.fields[def.key] ?? "").trim()) ctx.addIssue({ code: "custom", message: `Fill in "${def.label}" for the ${t.name.toLowerCase()}` });
    }
    for (const [key, value] of Object.entries(g.fields)) {
      const def = t.fields.find(d => d.key === key);
      if (!def) ctx.addIssue({ code: "custom", message: `Unknown field ${key} for ${t.name}` });
      else if (value.length > def.maxLength) ctx.addIssue({ code: "custom", message: `${def.label} is too long (max ${def.maxLength})` });
    }
  }),
  z.object({ kind: z.literal("sfx"), sound, placement: placementSchema, volume: z.number().finite().min(0.1).max(2).optional() }),
  z.object({
    kind: z.literal("media"), asset: z.string().regex(/^(?:hub|broll|up):[\w-]+$/).max(80), placement: placementSchema,
    seconds: z.number().finite().min(1).max(15).optional(), fit: z.enum(["cover", "contain"]).optional(),
    motion: z.enum(["kenburns", "none"]).optional(), hint: z.string().trim().max(120).optional(),
  }),
])).max(MAX_PICKS).refine(p => p.filter(x => x.kind === "graphic").length <= MAX_GRAPHICS, `Up to ${MAX_GRAPHICS} graphics`) as unknown as z.ZodType<EffectPick[]>;

/** Set times are typed against the whole clip; a trimmed clip starts at trim.start, so they move back by it. */
export function shiftForTrims(picks: EffectPick[], clips: { trim?: { start: number; end: number } }[]): EffectPick[] {
  const move = (x: { clip: number; t: number }) => ({ ...x, t: r2(Math.max(0, x.t - (clips[x.clip]?.trim?.start ?? 0))) });
  return picks.map(p => {
    if (p.placement.at !== "custom") return p;
    const { also, ...first } = p.placement;
    return { ...p, placement: { ...first, ...move(first), ...(also ? { also: also.map(move) } : {}) } } as EffectPick;
  });
}

/** A transition pick's styles in the order they're used: style, then its mix (shuffled once, seeded, if asked). */
function mixStyles(p: Extract<EffectPick, { kind: "transition" }>): Transition[] {
  const list = [p.style, ...(p.mix ?? []).filter(t => t !== p.style)];
  const unique = list.filter((t, i) => list.indexOf(t) === i);
  if (p.mixOrder !== "shuffle") return unique;
  let seed = [...unique.join()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);
  const rand = () => ((seed = (seed * 1103515245 + 12345) | 0) >>> 0) / 4294967296;
  for (let i = unique.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [unique[i], unique[j]] = [unique[j]!, unique[i]!];
  }
  return unique;
}

/** The planner places this one: index i here = `pick` in AiPlacement. */
export type AiPlacement = { pick: number; clip: number; at: number };
export const aiPicks = (picks: EffectPick[]) => picks.filter(p => p.placement.at === "ai");

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const r2 = (n: number) => Math.round(n * 100) / 100;
const transitionName = (type: string) => TRANSITION_GROUPS.flatMap(g => g.items).find(i => i.type === type)?.name ?? type;
function label(p: EffectPick): string {
  if (p.kind === "graphic") return GRAPHIC_TEMPLATES.find(t => t.id === p.template)?.name.toLowerCase() ?? "graphic";
  if (p.kind === "transition") return `${transitionName(p.style).toLowerCase()} transition`;
  if (p.kind === "zoom") return "zoom";
  if (p.kind === "media") return "photo or clip";
  return `${p.sound} sound`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Cut geometry without transitions (picks are placed before transitions shift things by fractions of a second). */
function geometry(segments: EditSegment[]) {
  const lens = segments.map(s => s.end - s.start);
  const starts: number[] = [];
  let acc = 0;
  for (const len of lens) { starts.push(acc); acc += len; }
  const outOf = (k: number, t: number) => starts[k]! + (t - segments[k]!.start);
  const srcOf = (out: number) => {
    let k = starts.findIndex((s, i) => out >= s && out < s + lens[i]!);
    if (k < 0) k = segments.length - 1;
    return { k, clip: segments[k]!.clip, t: segments[k]!.start + Math.min(Math.max(out - starts[k]!, 0), lens[k]!) };
  };
  return { lens, starts, total: acc, outOf, srcOf };
}

/** A source moment on the cut: the segment that keeps it, or the nearest kept moment (moved = true). */
function locate(segments: EditSegment[], clip: number, t: number): { k: number; t: number; moved: boolean } {
  const k = segments.findIndex(s => s.clip === clip && t >= s.start && t < s.end);
  if (k >= 0) return { k, t, moved: false };
  let best = -1;
  let dist = Infinity;
  for (const [i, s] of segments.entries()) {
    if (s.clip !== clip) continue;
    const d = t < s.start ? s.start - t : t - s.end;
    if (d < dist) { dist = d; best = i; } // strict: on a tie the earlier part wins
  }
  if (best < 0) return { k: 0, t: segments[0]!.start, moved: true };
  const s = segments[best]!;
  // Leave room after the moment so a zoom or card isn't squeezed against the end of the part.
  return { k: best, t: Math.min(Math.max(t, s.start), Math.max(s.start, s.end - 0.5)), moved: true };
}

/**
 * Turns agent picks into effects on the cut. aiPlacements are the planner's answers for "AI decides" picks; a pick the
 * planner didn't place gets a sensible spot from code, so "AI decides" never drops it. scenes[clip] = the scene-change
 * times inside each clip: "between" means every new clip or new scene (not jump cuts inside one scene).
 */
export function resolvePicks(picks: EffectPick[], segments: EditSegment[], aiPlacements: AiPlacement[] = [], scenes: number[][] = []): { effects: EditEffects; notes: string[] } {
  const out: EditEffects = { ...NO_EFFECTS, zooms: [], transitions: [], graphics: [], sfx: [] };
  const notes: string[] = [];
  if (!segments.length) return { effects: out, notes };
  const g = geometry(segments);
  const changes = sceneJoins(segments, scenes);
  const allJoins = segments.slice(1).map((_, i) => i + 1);
  const ai = aiPicks(picks);
  const pendingGraphics: { out: number; len: number; pick: Extract<EffectPick, { kind: "graphic" }> }[] = [];
  const startOf = (k: number) => ({ k, t: Math.min(segments[k]!.start + LEAD_IN, segments[k]!.end) });
  const startCard = picks.some(p => p.kind === "graphic" && p.placement.at === "start");
  // Long parts first (the first part only when it's all there is): where an AI-decides zoom or card lands by default.
  const roomy = segments.map((s, k) => ({ k, len: s.end - s.start })).filter(x => segments.length === 1 || x.k > 0 || !startCard)
    .sort((a, b) => b.len - a.len || a.k - b.k);
  const used = { zoom: 0, graphic: 0, sfx: 0, media: 1 };
  const fallback = (p: EffectPick, len: number): { k: number; t: number }[] => {
    if (p.kind === "sfx") {
      const k = changes[used.sfx++ % Math.max(changes.length, 1)];
      return [k === undefined ? startOf(0) : startOf(k)];
    }
    if (p.kind === "graphic" && !startCard && used.graphic === 0) { used.graphic++; return [startOf(0)]; }
    const n = p.kind === "zoom" ? used.zoom++ : p.kind === "media" ? used.media++ : used.graphic++;
    const pick = roomy[n % Math.max(roomy.length, 1)] ?? { k: 0, len: segments[0]!.end - segments[0]!.start };
    const s = segments[pick.k]!;
    return [{ k: pick.k, t: r2(s.start + Math.max(LEAD_IN, (pick.len - len) / 2)) }];
  };

  /** The part where scene n begins (scene 1 = the start); past the last scene → the last one, with a note. */
  const sceneStart = (p: EffectPick, n: number) => {
    const starts = [0, ...changes];
    if (n > starts.length) notes.push(`Your ${label(p)} for scene ${n} went in scene ${starts.length}: the reel only has ${starts.length} scene${starts.length === 1 ? "" : "s"}.`);
    return starts[Math.min(n, starts.length) - 1]!;
  };
  /** Source moments (segment index + source t) where a non-transition pick goes. */
  const moments = (p: EffectPick, len: number): { k: number; t: number }[] => {
    const pl: Placement = p.placement;
    const at = (clip: number, t: number) => {
      const hit = locate(segments, clip, t);
      if (hit.moved) notes.push(`Your ${label(p)} moved to ${mmss(g.outOf(hit.k, hit.t))} because ${mmss(t)} was trimmed.`);
      return { k: hit.k, t: hit.t };
    };
    switch (pl.at) {
      case "start": return [startOf(0)];
      case "end": {
        // Placed in reel time, so a short last part doesn't squeeze or drop it.
        // A sound (len 0) goes half a second before the last frame so it's heard in full.
        const end = g.srcOf(Math.max(0, g.total - (len || 0.5)));
        return [{ k: end.k, t: end.t }];
      }
      case "between":
        if (!changes.length) notes.push(`${cap(label(p))} at each new clip or scene was skipped: the video is one continuous shot.`);
        return changes.map(startOf);
      case "custom": return [{ clip: pl.clip, t: pl.t }, ...(pl.also ?? [])].map(x => at(x.clip, x.t));
      case "ai": {
        const placed = aiPlacements.find(a => a.pick === ai.indexOf(p));
        return placed ? [at(placed.clip, placed.at)] : fallback(p, len);
      }
      case "scene": return [startOf(sceneStart(p, pl.n))];
    }
  };

  const addSound = (name: string | undefined, k: number, t: number, volume?: number) => {
    if (name) out.sfx.push({ clip: segments[k]!.clip, at: r2(t), sound: name, ...(volume !== undefined ? { volume } : {}), source: "pick" });
  };
  /** The join (transition `after`) nearest a source moment. */
  const joinNear = (clip: number, t: number) => {
    const hit = locate(segments, clip, t);
    const s = segments[hit.k]!;
    return Math.min(Math.max(hit.t - s.start > (s.end - s.start) / 2 ? hit.k : hit.k - 1, 0), segments.length - 2);
  };

  for (const p of picks) {
    if (p.kind === "transition") {
      if (segments.length < 2) {
        notes.push(`Your ${label(p)} was skipped: the video is one continuous shot with no scene changes to move between.`);
        continue;
      }
      // Every new clip or scene; with no scene changes found, every join of the cut.
      const between = (changes.length ? changes : allJoins).map(k => k - 1);
      let afters: number[] = [];
      const pl = p.placement;
      if (pl.at === "between") afters = between;
      else if (pl.at === "start" || pl.at === "end") notes.push(`Transitions go between clips, so ${transitionName(p.style).toLowerCase()} at the ${pl.at} was skipped.`);
      else if (pl.at === "scene") {
        if (pl.n === 1) notes.push(`A transition can't go into the first scene, so ${transitionName(p.style).toLowerCase()} was skipped.`);
        else afters = [sceneStart(p, pl.n) - 1];
      } else if (pl.at === "custom") afters = [{ clip: pl.clip, t: pl.t }, ...(pl.also ?? [])].map(x => joinNear(x.clip, x.t));
      else {
        // AI decides: every new clip or scene when the footage has them (what an editor does); otherwise the
        // planner's spot among the jump cuts, or all of them.
        const spot = aiPlacements.find(a => a.pick === ai.indexOf(p));
        afters = changes.length || !spot ? between : [joinNear(spot.clip, spot.at)];
      }
      const duration = p.duration ?? TRANSITION_SECONDS;
      // A mix: each join takes the next style (in order, or a fixed shuffle); one transition per join, never stacked.
      const styles = mixStyles(p);
      let used = 0;
      for (const after of afters) {
        if (out.transitions.some(t => t.after === after)) continue;
        out.transitions.push({ after, type: styles[used % styles.length]!, duration, source: "pick" });
        used++;
        addSound(p.sound, after, Math.max(segments[after]!.start, segments[after]!.end - duration / 2));
      }
      if (styles.length > 1 && used < styles.length && used > 0) {
        notes.push(`${styles.length - used} of your ${styles.length} transition styles weren't used: the reel only has ${used} place${used === 1 ? "" : "s"} for them.`);
      }
      continue;
    }
    if (p.kind === "zoom") {
      const len = p.seconds ?? ZOOM_SECONDS;
      for (const m of moments(p, len)) {
        const s = segments[m.k]!;
        out.zooms.push({ clip: s.clip, start: r2(m.t), end: r2(Math.min(s.end, m.t + len)), scale: ZOOM_SCALE[p.strength], style: p.style, ...(p.focus ? { focus: p.focus } : {}), source: "pick" });
      }
      continue;
    }
    if (p.kind === "sfx") {
      for (const m of moments(p, 0)) addSound(p.sound, m.k, m.t, p.volume);
      continue;
    }
    if (p.kind === "media") {
      const len = p.seconds ?? MEDIA_SECONDS;
      for (const m of moments(p, len)) {
        // Shown for its full time on the reel (it may run past the end of the part it starts in).
        (out.media ??= []).push({ clip: segments[m.k]!.clip, start: r2(m.t), end: r2(m.t + len), asset: p.asset, fit: p.fit ?? "cover", motion: p.motion ?? "kenburns", label: "Photo or clip", source: "pick" });
      }
      continue;
    }
    const tpl = GRAPHIC_TEMPLATES.find(t => t.id === p.template);
    if (!tpl) continue;
    const len = p.seconds ?? tpl.seconds;
    for (const m of moments(p, len)) pendingGraphics.push({ out: g.outOf(m.k, m.t), len, pick: p });
  }

  for (const item of pendingGraphics) {
    const src = g.srcOf(item.out);
    const p = item.pick;
    out.graphics.push({
      clip: src.clip, start: r2(src.t), end: r2(src.t + item.len), label: GRAPHIC_TEMPLATES.find(t => t.id === p.template)!.name,
      html: templateHtml(p.template, p.fields, p.animation, p.style), template: p.template, animation: p.animation, fields: p.fields, ...(p.style ? { style: p.style } : {}), source: "pick",
    });
  }
  const spaced = spaceGraphics(out.graphics, segments);
  out.graphics = spaced.graphics;
  notes.push(...spaced.notes);
  // A card's sound goes where the card ended up.
  for (const [j, gr] of out.graphics.entries()) {
    const sound = pendingGraphics[spaced.origins[j]!]?.pick.sound;
    if (sound) out.sfx.push({ clip: gr.clip, at: gr.start, sound, source: "pick" });
  }
  return { effects: out, notes };
}

/**
 * One card on screen at a time: in reel order, a card that starts while another shows waits until 0.1 s after it ends;
 * one that would then run past the end of the reel is left out (with a note). Cards on cut-out moments pass through.
 */
export function spaceGraphics(graphics: EditEffects["graphics"], segments: EditSegment[]): { graphics: EditEffects["graphics"]; notes: string[]; origins: number[] } {
  const g = geometry(segments);
  const notes: string[] = [];
  const placed = graphics.map((gr, i) => {
    const k = segments.findIndex(s => s.clip === gr.clip && gr.start >= s.start - 0.05 && gr.start <= s.end + 0.05);
    return { gr, i, out: k < 0 ? null : g.outOf(k, Math.min(Math.max(gr.start, segments[k]!.start), segments[k]!.end)) };
  });
  const kept: EditEffects["graphics"] = [];
  const origins: number[] = [];
  const keep = (gr: EditEffects["graphics"][number], i: number) => { kept.push(gr); origins.push(i); };
  for (const x of placed) if (x.out === null) keep(x.gr, x.i);
  let busyUntil = -Infinity;
  for (const { gr, out, i } of placed.filter(x => x.out !== null).sort((a, b) => a.out! - b.out!)) {
    const len = Math.min(Math.max(gr.end - gr.start, 0.8), 8);
    const start = Math.max(out!, busyUntil + GAP);
    if (start + len > g.total + 1e-6) {
      notes.push(busyUntil === -Infinity
        ? `Your ${gr.label.toLowerCase()} was left out: the reel is shorter than the card.`
        : `Your ${gr.label.toLowerCase()} was left out: there was no room for it after the card before it.`);
      continue;
    }
    busyUntil = start + len;
    if (start === out) { keep(gr, i); continue; }
    const src = g.srcOf(start);
    keep({ ...gr, clip: src.clip, start: r2(src.t), end: r2(src.t + len) }, i);
  }
  return { graphics: kept, notes, origins };
}

/** Transitions saved against an earlier cut, moved onto a new cut by the part they follow (dropped if it was cut). */
export function reanchorTransitions(transitions: EditEffects["transitions"], oldCut: EditSegment[], newCut: EditSegment[]) {
  const notes: string[] = [];
  const out: EditEffects["transitions"] = [];
  for (const t of transitions) {
    const leaving = oldCut[t.after];
    const k = leaving ? newCut.findIndex((s, i) => i < newCut.length - 1 && s.clip === leaving.clip && Math.abs(s.end - leaving.end) <= 0.5) : -1;
    if (k < 0) { notes.push(`Your ${transitionName(t.type).toLowerCase()} transition was removed because the part it followed was cut.`); continue; }
    if (!out.some(x => x.after === k)) out.push({ ...t, after: k });
  }
  return { transitions: out, notes };
}

/** Only the agent's own effects (picks and modal edits); used when the cut is re-planned. */
export const agentOnly = (e: EditEffects): EditEffects => ({
  ...e, transitions: e.transitions.filter(x => x.source === "pick"), graphics: e.graphics.filter(x => x.source === "pick"),
  zooms: e.zooms.filter(x => x.source === "pick"), sfx: e.sfx.filter(x => x.source === "pick"), media: e.media?.filter(x => x.source === "pick"),
});
/** What the planner sees as "previous effects": its own, never the agent's (code places those). */
export const aiOnly = (e: EditEffects): EditEffects => ({
  ...e, transitions: e.transitions.filter(x => x.source !== "pick"), graphics: e.graphics.filter(x => x.source !== "pick"),
  zooms: e.zooms.filter(x => x.source !== "pick"), sfx: e.sfx.filter(x => x.source !== "pick"), media: e.media?.filter(x => x.source !== "pick"),
});

const overlaps = (a: { clip: number; start: number; end: number }, b: { clip: number; start: number; end: number }) =>
  a.clip === b.clip && a.start < b.end && b.start < a.end;

/** Agent picks win: the AI's extras are kept only where they don't collide with a pick. */
export function mergeEffects(picked: EditEffects, ai: EditEffects): EditEffects {
  const tag = <T extends { source?: "pick" | "ai" }>(x: T): T => ({ ...x, source: x.source ?? "ai" });
  return {
    transitions: [...picked.transitions, ...ai.transitions.filter(t => !picked.transitions.some(p => p.after === t.after)).map(tag)].sort((a, b) => a.after - b.after),
    graphics: [...picked.graphics, ...ai.graphics.filter(x => !picked.graphics.some(p => overlaps(p, x))).map(tag)],
    zooms: [...picked.zooms, ...ai.zooms.filter(x => !picked.zooms.some(p => overlaps(p, x))).map(tag)],
    sfx: [...picked.sfx, ...ai.sfx.filter(x => !picked.sfx.some(p => p.sound === x.sound && p.clip === x.clip && Math.abs(p.at - x.at) <= 0.6)).map(tag)],
    music: ai.music,
    cleanup: ai.cleanup || picked.cleanup,
    ...(picked.media?.length || ai.media?.length ? { media: [...(picked.media ?? []), ...(ai.media ?? [])] } : {}),
  };
}

/** Reel time → source moment on the saved cut (transitions included). Past the end = the last kept moment. */
export function outToSource(timeline: EditSegment[], effects: EditEffects, out: number): { clip: number; t: number } {
  const { outStarts } = mapEffects(effects, timeline);
  let k = 0;
  for (let i = 0; i < outStarts.length; i++) if (out >= outStarts[i]!) k = i;
  const s = timeline[k]!;
  return { clip: s.clip, t: r2(Math.min(s.start + Math.max(0, out - outStarts[k]!), s.end)) };
}

export type EditorEffect = {
  /** `${kind}:${index}` into the saved effects arrays. */
  id: string;
  kind: "transition" | "zoom" | "graphic" | "sfx";
  label: string;
  outStart: number;
  outEnd: number;
  /** Template graphics, transitions, zooms and sounds can be changed; AI-written graphics only moved or removed. */
  editable: boolean;
  item: EditEffects["graphics"][number] | EditEffects["transitions"][number] | EditEffects["zooms"][number] | EditEffects["sfx"][number];
};

/** The saved effects in reel time, for the revision modal. Effects whose moment was cut out are omitted. */
export function effectsForEditor(effects: EditEffects, timeline: EditSegment[]): EditorEffect[] {
  const { outStarts } = mapEffects(effects, timeline);
  const toOut = (clip: number, t: number) => {
    const k = timeline.findIndex(s => s.clip === clip && t >= s.start - 0.05 && t <= s.end + 0.05);
    return k < 0 ? null : r2(outStarts[k]! + Math.max(0, t - timeline[k]!.start));
  };
  const rows: EditorEffect[] = [];
  effects.transitions.forEach((t, i) => {
    const at = outStarts[t.after + 1];
    if (at !== undefined) rows.push({ id: `transition:${i}`, kind: "transition", label: cap(transitionName(t.type)), outStart: r2(at), outEnd: r2(at + t.duration), editable: true, item: t });
  });
  effects.graphics.forEach((g, i) => {
    const at = toOut(g.clip, g.start);
    if (at !== null) rows.push({ id: `graphic:${i}`, kind: "graphic", label: g.label, outStart: at, outEnd: r2(at + g.end - g.start), editable: !!g.template, item: g });
  });
  effects.zooms.forEach((z0, i) => {
    const at = toOut(z0.clip, z0.start);
    if (at !== null) rows.push({ id: `zoom:${i}`, kind: "zoom", label: z0.style === "push" ? "Push-in zoom" : "Punch-in zoom", outStart: at, outEnd: r2(at + z0.end - z0.start), editable: true, item: z0 });
  });
  effects.sfx.forEach((e, i) => {
    const at = toOut(e.clip, e.at);
    if (at !== null) rows.push({ id: `sfx:${i}`, kind: "sfx", label: `${cap(e.sound)} sound`, outStart: at, outEnd: at, editable: true, item: e });
  });
  return rows.sort((a, b) => a.outStart - b.outStart);
}

// ---------- Revision modal: the agent's edited effects ----------

const when = {
  clip: z.number().int().min(0).max(50).optional(), start: z.number().finite().min(0).optional(), end: z.number().finite().min(0).optional(),
  /** Reel time from the modal's player; converted to source time on the saved cut. */
  outStart: z.number().finite().min(0).optional(), outEnd: z.number().finite().min(0).optional(),
};
/** What the modal sends. HTML is never accepted: template graphics are rebuilt, AI graphics are referenced by index. */
export const editedEffectsSchema = z.object({
  transitions: z.array(z.object({ after: z.number().int().min(0), type: z.enum(TRANSITIONS), duration: z.number().finite().optional() })).max(40).optional(),
  graphics: z.array(z.object({
    ref: z.number().int().min(0).optional(), template: z.string().max(40).optional(), animation: z.enum(["in-up", "in-left", "in-right", "pop"]).optional(),
    fields: z.record(z.string().max(20), z.string().max(80)).optional(), style: cardStyleSchema.optional(), ...when,
  })).max(MAX_GRAPHICS).optional(),
  zooms: z.array(z.object({ style: z.enum(["push", "punch"]), strength: z.enum(["subtle", "medium", "strong"]).optional(), scale: z.number().finite().optional(), focus: z.enum(ZOOM_FOCUS).optional(), ...when })).max(20).optional(),
  sfx: z.array(z.object({ sound: z.string().max(20), at: z.number().finite().min(0).optional(), clip: when.clip, outStart: when.outStart, volume: z.number().finite().min(0.1).max(2).optional() })).max(30).optional(),
});
export type EditedEffects = z.infer<typeof editedEffectsSchema>;

/** Validates the modal's effects against the saved cut and effects; anything that doesn't check out is dropped. */
export function acceptEditedEffects(submitted: unknown, previous: EditEffects, timeline: EditSegment[]): EditEffects {
  const parsed = editedEffectsSchema.safeParse(submitted ?? {});
  const input = parsed.success ? parsed.data : {};
  const span = (x: { clip?: number; start?: number; end?: number; outStart?: number; outEnd?: number }, fallback: number) => {
    if (x.outStart !== undefined) {
      const src = outToSource(timeline, previous, x.outStart);
      const len = x.outEnd !== undefined && x.outEnd > x.outStart ? x.outEnd - x.outStart : fallback;
      return { clip: src.clip, start: src.t, end: r2(src.t + len) };
    }
    if (x.clip === undefined || x.start === undefined) return null;
    return { clip: x.clip, start: r2(x.start), end: r2(x.end !== undefined && x.end > x.start ? x.end : x.start + fallback) };
  };
  // Photos/clips aren't edited in the modal yet: they stay as they were.
  const out: EditEffects = { ...NO_EFFECTS, music: previous.music, cleanup: previous.cleanup, zooms: [], transitions: [], graphics: [], sfx: [], ...(previous.media?.length ? { media: previous.media } : {}) };
  for (const t of input.transitions ?? []) {
    if (t.after > timeline.length - 2 || out.transitions.some(x => x.after === t.after)) continue;
    out.transitions.push({ after: t.after, type: t.type, duration: Math.min(Math.max(t.duration ?? TRANSITION_SECONDS, 0.2), 1), source: "pick" });
  }
  for (const g of input.graphics ?? []) {
    if (g.template) {
      const tpl = GRAPHIC_TEMPLATES.find(x => x.id === g.template);
      if (!tpl) continue;
      const fields = Object.fromEntries(Object.entries(g.fields ?? {}).filter(([k]) => tpl.fields.some(d => d.key === k)));
      if (tpl.fields.some(d => !d.optional && !(fields[d.key] ?? "").trim())) continue; // an empty card is never rendered
      const animation = g.animation && tpl.animations.includes(g.animation) ? g.animation : tpl.animations[0]!;
      const at = span(g, tpl.seconds);
      if (!at) continue;
      out.graphics.push({ ...at, label: tpl.name, html: templateHtml(tpl.id, fields, animation, g.style), template: tpl.id, animation, fields, ...(g.style ? { style: g.style } : {}), source: "pick" });
    } else if (g.ref !== undefined) {
      const prev = previous.graphics[g.ref];
      if (!prev || prev.template) continue; // only the AI's own graphics are referenced; templates are always rebuilt
      const at = span(g, prev.end - prev.start) ?? { clip: prev.clip, start: prev.start, end: prev.end };
      out.graphics.push({ ...prev, ...at, source: "ai" });
    }
  }
  for (const z0 of input.zooms ?? []) {
    const at = span(z0, ZOOM_SECONDS);
    if (!at) continue;
    const scale = z0.strength ? ZOOM_SCALE[z0.strength] : Math.min(Math.max(z0.scale ?? ZOOM_SCALE.medium, 1.03), 1.5);
    out.zooms.push({ ...at, scale, style: z0.style, ...(z0.focus ? { focus: z0.focus } : {}), source: "pick" });
  }
  for (const e of input.sfx ?? []) {
    if (!(e.sound in SOUNDS)) continue;
    const at = e.outStart !== undefined ? outToSource(timeline, previous, e.outStart) : e.clip !== undefined && e.at !== undefined ? { clip: e.clip, t: e.at } : null;
    if (at) out.sfx.push({ clip: at.clip, at: r2(at.t), sound: e.sound, ...(e.volume !== undefined ? { volume: e.volume } : {}), source: "pick" });
  }
  out.graphics = spaceGraphics(out.graphics, timeline).graphics;
  return out;
}

/** Reel time where each join between parts starts (index = transition `after`), for adding/moving transitions. */
export const cutJoins = (effects: EditEffects, timeline: EditSegment[]) => mapEffects(effects, timeline).outStarts.slice(1).map(r2);

/**
 * The agent's effects for a freshly planned cut:
 * - a revision carrying modal edits → those edits;
 * - a later written revision after any modal edits → the agent's own effects as last rendered (removals stay removed);
 * - otherwise → the order's picks, placed on the new cut.
 * Transitions saved against the old cut are moved to the new one by the part they follow.
 */
export function agentEffects(order: Pick<ReelOrder, "timeline" | "effects" | "revisions">, picks: EffectPick[], cut: EditSegment[], placements: AiPlacement[], scenes: number[][] = []): { effects: EditEffects | null; notes: string[] } {
  const last = order.revisions.at(-1);
  const carried = last?.effects ?? (order.revisions.some(r => r.effects) && order.effects ? agentOnly(order.effects) : null);
  if (carried && order.timeline) {
    const moved = reanchorTransitions(carried.transitions, order.timeline, cut);
    return { effects: { ...carried, transitions: moved.transitions }, notes: moved.notes };
  }
  return picks.length ? resolvePicks(picks, cut, placements, scenes) : { effects: null, notes: [] };
}
