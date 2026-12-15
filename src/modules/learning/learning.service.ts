// SpaceMatch Academy and the 90-day Growth Playbook checklist (was convex/training.ts, trainingFiles.ts, growth.ts).
import { and, eq } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { objectSize, signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound } from "../../utils/http-error.js";
import { users } from "../users/user.model.js";
import { GROWTH_ITEM_IDS, GROWTH_LEVELS } from "./growth.defs.js";
import { type AcademyData, type GrowthData, learningProgress, type LearningRow } from "./learning.model.js";
import { PASS_MARK, TRACK_IDS, TRAINING_MODULE_IDS, TRAINING_TRACKS } from "./training.defs.js";

const isStaff = (a: AuthUser) => a.role === "admin" || a.role === "ops";
const ownEmail = (a: AuthUser) => a.email.toLowerCase();

async function load<T extends AcademyData | GrowthData>(email: string, program: "academy" | "growth") {
  const [row] = await getOrm().select().from(learningProgress)
    .where(and(eq(learningProgress.email, email), eq(learningProgress.program, program)));
  return row as (LearningRow & { data: T }) | undefined;
}

async function save(actor: AuthUser, program: "academy" | "growth", data: AcademyData | GrowthData) {
  const now = new Date();
  await getOrm().insert(learningProgress).values({ email: ownEmail(actor), program, name: actor.name, data, startedAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: [learningProgress.email, learningProgress.program], set: { data, name: actor.name, updatedAt: now } });
}

/** People who show up in the team views: the active roster (agents and admins). */
async function roster() {
  const rows = await getOrm().select({ name: users.name, email: users.email, role: users.role }).from(users).where(eq(users.status, "active")).orderBy(users.name);
  return rows.filter(u => u.role === "agent" || u.role === "broker" || u.role === "admin");
}

async function teamRows(program: "academy" | "growth") {
  const [people, rows] = await Promise.all([roster(), getOrm().select().from(learningProgress).where(eq(learningProgress.program, program))]);
  const byEmail = new Map(rows.map(r => [r.email, r]));
  const list = people.map(p => ({ name: p.name, email: p.email, row: byEmail.get(p.email) }));
  for (const r of rows) if (!people.some(p => p.email === r.email)) list.push({ name: r.name, email: r.email, row: r });
  return list;
}

// ---------- Academy ----------

const emptyAcademy = (): AcademyData => ({ done: [], quiz: {}, certs: {} });

function trackStatus(d: AcademyData | null) {
  const done = new Set((d?.done ?? []).filter(id => TRAINING_MODULE_IDS.includes(id)));
  return TRAINING_TRACKS.map(t => {
    const n = t.modules.filter(m => done.has(m.id)).length;
    const quiz = d?.quiz?.[t.id] ?? null;
    const cert = d?.certs?.[t.id] ?? null;
    const passed = !!quiz && quiz.best >= PASS_MARK;
    const status = cert ? "certified" : n === t.modules.length && passed ? "ready" : n > 0 || quiz ? "in_progress" : "not_started";
    return { id: t.id, title: t.title, done: n, total: t.modules.length, quiz, passed, cert, status };
  });
}

export async function academyMine(actor: AuthUser) {
  const d = (await load<AcademyData>(ownEmail(actor), "academy"))?.data ?? null;
  return {
    done: (d?.done ?? []).filter(id => TRAINING_MODULE_IDS.includes(id)),
    total: TRAINING_MODULE_IDS.length,
    tracks: trackStatus(d),
    isStaff: isStaff(actor),
    isShared: false,
  };
}

export async function academyToggle(actor: AuthUser, moduleId: string, done: boolean) {
  if (!TRAINING_MODULE_IDS.includes(moduleId)) throw badRequest("Unknown module.");
  const d = { ...emptyAcademy(), ...(await load<AcademyData>(ownEmail(actor), "academy"))?.data };
  const cur = new Set(d.done);
  if (done) cur.add(moduleId);
  else cur.delete(moduleId);
  await save(actor, "academy", { ...d, done: [...cur] });
}

/** Certification check: answers are option indexes in the original order. Keeps the best score. */
export async function academyQuiz(actor: AuthUser, trackId: string, answers: number[]) {
  const t = TRAINING_TRACKS.find(x => x.id === trackId);
  if (!t) throw badRequest("Unknown track.");
  if (answers.length !== t.quiz.length) throw badRequest("Answer every question.");
  const correct = t.quiz.map((q, i) => answers[i] === q.answer);
  const score = correct.filter(Boolean).length;
  const d = { ...emptyAcademy(), ...(await load<AcademyData>(ownEmail(actor), "academy"))?.data };
  const prev = d.quiz[trackId];
  d.quiz = { ...d.quiz, [trackId]: { best: Math.max(score, prev?.best ?? 0), total: t.quiz.length, at: new Date().toISOString(), tries: (prev?.tries ?? 0) + 1 } };
  await save(actor, "academy", d);
  return { score, total: t.quiz.length, passed: score >= PASS_MARK, correct };
}

/** Staff sign-off once an agent is "ready" (all modules + check passed). on = false removes it. */
export async function academyCertify(actor: AuthUser, email: string, trackId: string, on: boolean) {
  if (!isStaff(actor)) throw forbidden("Only team leads can sign off.");
  if (!TRACK_IDS.includes(trackId)) throw badRequest("Unknown track.");
  const row = await load<AcademyData>(email.toLowerCase(), "academy");
  if (!row) throw notFound("This agent hasn't started the Academy yet.");
  const d = { ...emptyAcademy(), ...row.data };
  const st = trackStatus(d).find(s => s.id === trackId);
  if (on && st?.status !== "ready" && st?.status !== "certified") throw badRequest("They need every module done and the check passed first.");
  const certs = { ...d.certs };
  if (on) certs[trackId] = { by: actor.name || actor.email, at: new Date().toISOString() };
  else delete certs[trackId];
  await getOrm().update(learningProgress).set({ data: { ...d, certs } })
    .where(and(eq(learningProgress.email, row.email), eq(learningProgress.program, "academy")));
}

export async function academyTeam(actor: AuthUser) {
  if (!isStaff(actor)) throw forbidden("Staff access required.");
  const list = (await teamRows("academy")).map(({ name, email, row }) => {
    const tracks = trackStatus((row?.data as AcademyData | undefined) ?? null);
    return {
      name, email, updatedAt: row?.updatedAt ?? null, tracks,
      done: tracks.reduce((n, t) => n + t.done, 0), total: TRAINING_MODULE_IDS.length,
      certified: tracks.filter(t => t.status === "certified").length, ready: tracks.filter(t => t.status === "ready").length,
    };
  });
  return list.sort((a, b) => b.ready - a.ready || b.certified - a.certified || b.done - a.done
    || (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0) || a.name.localeCompare(b.name));
}

// Private training PDFs (they name real clients and deal numbers): in storage, links only for agents and staff.
export const TRAINING_FILES = [...new Set(TRAINING_TRACKS.flatMap(t => t.modules.flatMap(m => (m.file ? [m.file] : []))))];
export const trainingFileKey = (file: string) => `training/${file}.pdf`;

export async function academyFiles(actor: AuthUser) {
  if (actor.role === "guest") return {};
  const out: Record<string, string | null> = {};
  await Promise.all(TRAINING_FILES.map(async f => {
    out[f] = (await objectSize(trainingFileKey(f)).catch(() => null)) ? await signedDownloadUrl(trainingFileKey(f), 3600) : null;
  }));
  return out;
}

// ---------- 90-day plan ----------

export async function growthMine(actor: AuthUser) {
  const row = await load<GrowthData>(ownEmail(actor), "growth");
  return { done: row?.data.done ?? [], level: row?.data.level ?? 1, startedAt: row?.startedAt ?? null, total: GROWTH_ITEM_IDS.length };
}

export async function growthToggle(actor: AuthUser, itemId: string, done: boolean) {
  if (!GROWTH_ITEM_IDS.includes(itemId)) throw badRequest("Unknown item.");
  const d: GrowthData = { done: [], level: 1, ...(await load<GrowthData>(ownEmail(actor), "growth"))?.data };
  const set = new Set(d.done);
  if (done) set.add(itemId);
  else set.delete(itemId);
  await save(actor, "growth", { ...d, done: [...set] });
}

export async function growthLevel(actor: AuthUser, level: number) {
  const row = await load<GrowthData>(ownEmail(actor), "growth");
  if (!row) return; // the level is remembered once they've started
  await getOrm().update(learningProgress).set({ data: { ...row.data, level } })
    .where(and(eq(learningProgress.email, row.email), eq(learningProgress.program, "growth")));
}

export async function growthTeam(actor: AuthUser) {
  if (!isStaff(actor)) throw forbidden("Staff access required.");
  const levels = GROWTH_LEVELS.map(l => ({ title: l.title, ids: new Set(l.weeks.flatMap(w => w.items.map(i => i.id))) }));
  const list = (await teamRows("growth")).map(({ name, email, row }) => {
    const done = new Set((row?.data as GrowthData | undefined)?.done ?? []);
    return {
      name, email, done: done.size, total: GROWTH_ITEM_IDS.length,
      levels: levels.map(l => ({ title: l.title, done: [...l.ids].filter(i => done.has(i)).length, total: l.ids.size })),
      startedAt: row?.startedAt ?? null, updatedAt: row?.updatedAt ?? null,
    };
  });
  return list.sort((a, b) => b.done - a.done || (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0) || a.name.localeCompare(b.name));
}
