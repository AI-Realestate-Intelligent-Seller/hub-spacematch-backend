// Scene changes inside a clip (beans → pouring → machine in one file). The cut is split at them so "between clips"
// picks and transitions also work for a single video, and the planner is told where each scene starts.
import type { EditSegment } from "./reel.model.js";

const EDGE = 0.8; // ignore changes this close to the start or end of a clip
const MIN_GAP = 1; // and changes closer together than this (flashes, fast pans)
const MIN_PIECE = 1; // never split off a part shorter than this
const SKIP = 3; // a cut that jumps this far in the same clip lands on different footage: count it as a new scene

/** pts_time values from ffmpeg's `select='gt(scene,X)',showinfo` log. */
export const parseSceneLog = (log: string): number[] =>
  [...log.matchAll(/pts_time:\s*(\d+(?:\.\d+)?)/g)].map(m => Number(m[1]));

/** Usable scene-change times in a clip of `duration` seconds. */
export function sceneTimes(raw: number[], duration: number): number[] {
  const out: number[] = [];
  for (const t of [...raw].sort((a, b) => a - b)) {
    if (t < EDGE || t > duration - EDGE) continue;
    if (out.length && t - out.at(-1)! < MIN_GAP) continue;
    out.push(Math.round(t * 100) / 100);
  }
  return out;
}

/** ffmpeg arguments that log scene changes (run with -v info; read stderr). */
export const sceneArgs = (source: string, threshold = 0.3) =>
  ["-nostdin", "-hide_banner", "-v", "info", "-i", source, "-an", "-vf", `scale=160:-2,select='gt(scene,${threshold})',showinfo`, "-f", "null", "-"];

/**
 * Splits each part at the scene changes inside it. lastPiece[k] = index of the final piece of old part k, so
 * transitions saved against the old cut (`after: k`) can be moved onto the split cut.
 */
export function splitAtScenes(segments: EditSegment[], scenes: number[][], words: { start: number; end: number }[][] = []): { segments: EditSegment[]; lastPiece: number[] } {
  const out: EditSegment[] = [];
  const lastPiece: number[] = [];
  // A split inside a spoken word would drop it from the captions: move it to the nearer edge of the word.
  const clear = (clip: number, t: number) => {
    const w = (words[clip] ?? []).find(x => x.start < t && t < x.end);
    return !w ? t : t - w.start < w.end - t ? w.start : w.end;
  };
  for (const s of segments) {
    let start = s.start;
    for (const t of (scenes[s.clip] ?? []).map(x => clear(s.clip, x))) {
      if (t - start >= MIN_PIECE && s.end - t >= MIN_PIECE) {
        out.push({ ...s, start, end: t });
        start = t;
      }
    }
    out.push({ ...s, start, end: s.end });
    lastPiece.push(out.length - 1);
  }
  return { segments: out, lastPiece };
}

/** Joins (index k = the part that begins there) that are a new clip, a new scene or a big skip, not a jump cut inside one scene. */
export function sceneJoins(segments: EditSegment[], scenes: number[][]): number[] {
  const joins: number[] = [];
  for (let k = 1; k < segments.length; k++) {
    const prev = segments[k - 1]!;
    const cur = segments[k]!;
    const newScene = prev.clip !== cur.clip || Math.abs(cur.start - prev.end) >= SKIP
      || (scenes[cur.clip] ?? []).some(t => t >= prev.end - 0.3 && t <= cur.start + 0.3);
    if (newScene) joins.push(k);
  }
  return joins;
}
