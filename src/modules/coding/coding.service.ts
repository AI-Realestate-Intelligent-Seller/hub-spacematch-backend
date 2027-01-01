// Coding desk: an admin describes a change → the AI codes it (coding.agent.ts) → its changes go on the branch desk/<n>
// in the API and website repos (and in Kohda's, when it changed) → GitHub runs the checks → the admin looks at the
// preview the AI made (coding.drawn.ts: a link without sign-in, one hour) and approves → merged into main, which Vercel puts live; for Kohda, Render's deploy hook
// (coding.kohda.ts).
//
// A task can instead be for one of the asking admin's own GitHub repos (targetRepo, coding.repos.ts): then it has a
// single repo (key "own", reached with that admin's GitHub connection), no preview, test or live database or deploy:
// the pull request's own checks, then Approve merges it into that repo's default branch and the task is done.
// Only that admin sees and steers it. Each task's AI session (its sandbox) is deleted once the task is finished.
//
// Nothing here waits: each task moves one step per sync. A sync runs when an admin has the task open and from the
// "coding-sync" cron every 5 minutes. A lock per task keeps two syncs (or a sync and a button) apart.
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { putObject, readReportObject, signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, HttpError, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { notify } from "../notifications/notification.service.js";
import * as ai from "./coding.agent.js";
import { endPreview, keepPreview, previewPages } from "./coding.drawn.js";
import * as github from "./coding.github.js";
import { ghOf, resolveTarget, type Target, targetOf } from "./coding.repos.js";
import { deployKohda, kohdaLive } from "./coding.kohda.js";
import { type Check, type CodingTask, codingTasks, hasPreview, OWN, PREVIEWED, type Problem, REPOS, type Repo, type RepoKey, type RepoWork } from "./coding.model.js";
import { pendingMigrations, undoLiveDatabase, undoOf, undoTestDatabase, updateLiveDatabase, type Migration } from "./coding.migrations.js";

const MINUTE = 60_000;
const LOCK_SECONDS = 180;
const SYNC_EVERY_MS = 5_000;
export const DEFAULT_BUDGET = 500;
export const MAX_BUDGET = 2500;
/** Less than this left isn't worth starting a new session with. */
export const MIN_START = 50;
const SHOT_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const NAMES: Record<RepoKey, string> = { backend: "the API", kohda: "Kohda", frontend: "the website", own: "the repository" };
/** With no checks reported on a personal repo's pull request after this long, it has none. */
export const NO_CHECKS_AFTER_MS = 3 * 60_000;

export const taskBody = z.object({
  title: z.string().trim().min(3, "Give the task a short title.").max(120),
  details: z.string().trim().min(10, "Describe what should change.").max(10_000),
  doneWhen: z.string().trim().max(3000).optional(),
  model: z.enum(Object.keys(ai.MODELS) as [ai.CodingModel, ...ai.CodingModel[]]).default("claude-opus-5-5"),
  budgetCents: z.number().int().min(100, "The budget must be at least $1.").max(MAX_BUDGET, `The budget can be $${MAX_BUDGET / 100} at most.`).default(DEFAULT_BUDGET),
  shotKeys: z.array(z.string().max(200)).max(5, "Up to 5 screenshots.").default([]),
  /** The approved plan, and the session that wrote it: the build continues there (coding.plan.ts). */
  plan: z.string().trim().max(20_000).optional(),
  planSessionId: z.string().regex(/^[\w-]{10,80}$/, "Unknown plan.").optional(),
  /** One of the admin's own GitHub repos ("owner/name"); empty or "hub" = the Hub. */
  repo: z.string().trim().max(201).optional(),
}).strict();
export const changesBody = z.object({ text: z.string().trim().min(3, "Describe what should change.").max(5000) }).strict();
export const budgetBody = z.object({ budgetCents: z.number().int().max(MAX_BUDGET, `The budget can be $${MAX_BUDGET / 100} at most.`) }).strict();
export const approveBody = z.object({
  /** The commits the admin saw; approving anything newer is refused. */
  heads: z.partialRecord(z.enum([...REPOS, OWN]), z.string()),
  /** No longer used: Approve updates the live database itself. Still accepted from older pages. */
  databaseUpdated: z.boolean().optional(),
}).strict();

const db = () => getOrm();
export const branchOf = (t: Pick<CodingTask, "number">) => `desk/${t.number}`;
const spent = (t: CodingTask) => t.earlierCostCents + t.costCents;
/** The repos a task works in: the Hub's three, or the admin's own one. */
export const keysOf = (t: Pick<CodingTask, "targetRepo">): readonly RepoKey[] => (t.targetRepo ? [OWN] : REPOS);
const isOwn = (t: Pick<CodingTask, "targetRepo">) => Boolean(t.targetRepo);
const changed = (t: CodingTask) => keysOf(t).filter(r => t.repos[r]?.files.length);
const nameIn = (t: CodingTask, key: RepoKey) => (key === OWN ? (t.targetRepo ?? NAMES.own) : NAMES[key]);
/** How to reach each of the task's repos on GitHub (the owner's token for a personal repo). */
async function refsOf(t: CodingTask): Promise<(key: RepoKey) => github.RepoRef> {
  const target = await targetOf(t);
  return key => (key === OWN ? ghOf(target as Extract<Target, { kind: "own" }>) : key);
}
const mainOf = (t: CodingTask) => t.targetBranch ?? "main";
/** A personal repo's checks: none reported after a few minutes = it has none. */
export function ownChecks(check: Check, waitedMs: number): Check {
  if (check.state === "waiting" && !check.url && waitedMs > NO_CHECKS_AFTER_MS) return { state: "passed", note: "No automatic checks in this repo" };
  return check;
}
/** The task is over: deletes its preview and its AI session (its sandbox, clone and token) once nothing more will be asked of it. */
async function endTaskSession(t: CodingTask): Promise<CodingTask> {
  await endPreview(t.id).catch(e => logger.warn("coding desk: preview not deleted", { task: t.number, error: String((e as Error)?.message ?? e).slice(0, 200) }));
  if (!t.sessionId) return t;
  try {
    await ai.endSession(t.sessionId);
  } catch (e) {
    logger.warn("coding desk: session not ended", { task: t.number, error: String((e as Error)?.message ?? e).slice(0, 200) });
    return t;
  }
  return save(t, { sessionId: null, earlierCostCents: spent(t), costCents: 0 });
}
const kohdaChanged = (t: Pick<CodingTask, "repos">) => Boolean(t.repos.kohda?.files.length);
const since = (d: Date | null) => (d ? Date.now() - d.getTime() : 0);
const said = (e: unknown) => (e instanceof HttpError ? e.message : "Something went wrong. It will be tried again by itself.");
const MIGRATION = /^src\/db\/migrations\/[^/]+\.sql$/;

/** `own`: a task in an admin's own repo needs only the AI settings (GitHub is the admin's connection). */
function missingSettings(own = false) {
  const c = config.coding;
  return Object.entries({
    CODING_ANTHROPIC_API_KEY: c.apiKey, CODING_AGENT_ID: c.agentId, CODING_ENVIRONMENT_ID: c.environmentId,
    ...(own ? {} : { CODING_GITHUB_TOKEN: c.githubToken, CODING_GITHUB_READ_TOKEN: c.githubReadToken }),
  }).filter(([, v]) => !v).map(([name]) => name);
}
export function needSetup(own = false) {
  const missing = missingSettings(own);
  if (missing.length) throw serviceUnavailable(`The Coding desk isn't set up yet. Missing on the backend: ${missing.join(", ")}.`);
}

// ---- Rows and locks ---------------------------------------------------------------------------------------

type Patch = Partial<typeof codingTasks.$inferInsert>;
async function save(t: CodingTask, patch: Patch): Promise<CodingTask> {
  const [row] = await db().update(codingTasks).set({ ...patch, updatedAt: new Date() }).where(eq(codingTasks.id, t.id)).returning();
  if (!row) throw notFound("Task not found.");
  return row;
}

async function load(id: string) {
  const [row] = await db().select().from(codingTasks).where(eq(codingTasks.id, id));
  if (!row) throw notFound("Task not found.");
  return row;
}

async function claim(id: string) {
  const [row] = await db().update(codingTasks).set({ lockedUntil: sql`now() + make_interval(secs => ${LOCK_SECONDS})` })
    .where(and(eq(codingTasks.id, id), or(isNull(codingTasks.lockedUntil), lt(codingTasks.lockedUntil, sql`now()`)))).returning();
  return row;
}
const release = (id: string) => db().update(codingTasks).set({ lockedUntil: null }).where(eq(codingTasks.id, id));

/** Runs an admin's action on the task, after any sync that is going on. */
async function act(id: string, run: (t: CodingTask) => Promise<CodingTask>) {
  needSetup(isOwn(await load(id)));
  let task = await claim(id);
  for (let i = 0; !task && i < 20; i++) {
    await new Promise(r => setTimeout(r, 1000));
    task = await claim(id);
  }
  if (!task) throw conflict("The desk is busy with this task. Try again in a moment.");
  try {
    return await view(await run(task));
  } finally {
    await release(id);
  }
}

const line = (t: CodingTask, ...texts: string[]) => [...t.log, ...texts.map(text => ({ at: new Date().toISOString(), text }))].slice(-80);

/** Others who want to hear when a task needs a person, is ready or is live (the Slack thread it came from).
 *  Registered by those modules, so the desk doesn't depend on them. A listener that fails is only logged. */
type TaskNews = (t: CodingTask) => Promise<void>;
const newsListeners: TaskNews[] = [];
export const onTaskNews = (listener: TaskNews) => void newsListeners.push(listener);

/** Vercel's test site of the task's branch, once it's built: an extra to click through, never waited for. */
export const previewUrlOf = (t: CodingTask) =>
  !isOwn(t) && t.repos.frontend?.preview?.state === "passed" && !mergedAny(t) ? github.previewUrl("frontend", branchOf(t)) : null;

/** Puts the task in a waiting-for-a-person state and tells whoever added it (once per change). */
async function park(t: CodingTask, status: "ready" | "attention" | "live", note: string | null, problem: Problem | null = null, extra: Patch = {}) {
  const news = t.status !== status || t.problem !== problem;
  const row = await save(t, { ...extra, status, note, problem, ...(news && note ? { log: line({ ...t, log: (extra.log as CodingTask["log"]) ?? t.log }, note) } : {}) });
  if (news) {
    const title = status === "ready" ? `Ready to preview: ${t.title}` : status === "live" ? `Now live: ${t.title}` : `Needs you: ${t.title}`;
    await notify(t.createdBy, "team", { title, body: note ?? "Open the Coding desk to look at it.", url: `/admin-panel/coding/${t.id}` }, 86_400);
    for (const listener of newsListeners) await listener(row).catch(e => logger.warn("coding desk: news listener failed", { task: t.number, error: String((e as Error)?.message ?? e).slice(0, 200) }));
  }
  return row;
}

// ---- Reading ----------------------------------------------------------------------------------------------

/** What the admin should know before approving, from the list of changed files. */
function cautions(t: CodingTask) {
  if (isOwn(t)) {
    const own = t.repos.own?.files ?? [];
    return [
      own.some(f => /(^|\/)(package\.json|pyproject\.toml|requirements\.txt|go\.mod|Cargo\.toml|Gemfile)$/.test(f.path)) && "It adds or updates an outside package.",
      `Approve merges it into ${mainOf(t)} of ${t.targetRepo}. If that repository deploys by itself, it goes live then.`,
    ].filter((x): x is string => Boolean(x));
  }
  const files = changed(t).flatMap(repo => t.repos[repo]!.files.map(f => `${repo}/${f.path}`));
  return [
    files.some(p => /(^|\/)(package\.json|pyproject\.toml)$/.test(p)) && "It adds or updates an outside package.",
    files.some(p => p === "backend/src/config/env.ts") && "It adds or changes a setting on the backend. The summary says whether you need to fill it in.",
    files.some(p => p === "kohda/src/kohda/core/config.py") && "It adds or changes a setting on Kohda. The summary says whether you need to fill it in (Render › Kohda › Environment).",
    files.some(p => /^backend\/src\/(modules\/(auth|users|settings)|middlewares|auth)\//.test(p) || /^kohda\/src\/kohda\/(api\/security|rag\/access|code\/github)\.py$/.test(p))
      && "It touches sign-in, accounts or permissions. Ask a developer to look at it too.",
    files.some(p => /card-payment|stripe/i.test(p)) && "It touches card payments. Ask a developer to look at it too.",
    kohdaChanged(t) && "It changes Kohda, which has no preview: only its automatic checks test that part.",
    PREVIEWED.some(r => t.repos[r]?.preview?.state === "failed") && "Vercel couldn't build its test site, so it may not go live after Approve either. Check Vercel first.",
  ].filter((x): x is string => Boolean(x));
}

const NO_PREVIEW = "No preview: ";
async function previewOf(t: CodingTask) {
  const pages = t.status === "ready" ? await previewPages(t.id) : 0;
  if (pages) return { state: "ready" as const, pages };
  const why = [...t.log].reverse().find(l => l.text.startsWith(NO_PREVIEW))?.text.slice(NO_PREVIEW.length);
  return { state: "none" as const, note: why ?? null };
}

async function view(t: CodingTask) {
  const { lockedUntil: _l, outputId: _o, sessionId, sessionRounds: _r, lastEventAt: _e, shotKeys, costCents: _c, earlierCostCents: _x, ownerUserId: _u, ...rest } = t;
  return {
    ...rest,
    /** "SpaceMatch Hub" or the admin's repo, as the pages show it. */
    repoLabel: t.targetRepo ?? "SpaceMatch Hub",
    pullUrl: t.repos.own?.pull?.url ?? null,
    branch: branchOf(t),
    modelName: ai.MODELS[t.model as ai.CodingModel] ?? t.model,
    spentCents: spent(t),
    canResume: Boolean(sessionId),
    /** The preview to look at before approving (coding.drawn.ts). none: `note` says why. */
    preview: await previewOf(t),
    /** Vercel's test site, when there is one. */
    previewUrl: previewUrlOf(t),
    databaseChange: changed(t).some(r => t.repos[r]!.files.some(f => MIGRATION.test(f.path))),
    cautions: cautions(t),
    /** What an approval of this version sends as `heads` (Kohda reads it here). */
    approveHeads: Object.fromEntries(changed(t).map(r => [r, t.repos[r]!.head])),
    shots: await Promise.all(shotKeys.map(k => signedDownloadUrl(k).catch(() => null))).then(urls => urls.filter((u): u is string => Boolean(u))),
  };
}

/** A personal task is the owner's alone: anyone else is told it doesn't exist. */
export const canSee = (actor: Pick<AuthUser, "id">, t: Pick<CodingTask, "targetRepo" | "ownerUserId">) => !t.targetRepo || t.ownerUserId === actor.id;
export async function mustSee(actor: AuthUser, id: string) {
  const t = await load(id);
  if (!canSee(actor, t)) throw notFound("Task not found.");
  return t;
}

export async function list(actor: AuthUser) {
  const rows = await db().select().from(codingTasks)
    .where(or(isNull(codingTasks.targetRepo), eq(codingTasks.ownerUserId, actor.id)))
    .orderBy(desc(codingTasks.number)).limit(200);
  return {
    missing: missingSettings(),
    /** What a task in an admin's own repo still needs (no Hub GitHub tokens). */
    missingForOwn: missingSettings(true),
    models: Object.entries(ai.MODELS).map(([id, name]) => ({ id, name })),
    defaultBudgetCents: DEFAULT_BUDGET,
    maxBudgetCents: MAX_BUDGET,
    tasks: rows.map(t => ({
      id: t.id, number: t.number, title: t.title, repo: t.targetRepo, status: t.status, problem: t.problem, note: t.note,
      spentCents: spent(t), budgetCents: t.budgetCents, createdBy: t.createdBy, createdAt: t.createdAt, updatedAt: t.updatedAt,
    })),
  };
}

/** One task, brought up to date first. */
/** The stored task (as is, not the page's view of it). */
export const loadTask = (id: string) => load(id);

export async function get(id: string) {
  const t = await load(id);
  const stale = !t.syncedAt || since(t.syncedAt) > SYNC_EVERY_MS;
  return view(stale && !missingSettings(isOwn(t)).length ? await syncOne(t) : t);
}

// ---- Starting and steering --------------------------------------------------------------------------------

export const shotPrefix = (u: Pick<AuthUser, "id">) => `coding/${u.id}/`;
/** The name a screenshot gets on the AI's machine. */
export const shotName = (key: string, i: number) => `screenshot-${i + 1}.${key.split(".").pop()}`;

/** The task's screenshots, read from storage, for a new session (missing ones are left out). */
export async function loadShots(keys: string[]) {
  const shots = await Promise.all(keys.map(async (key, i) => {
    const ext = key.split(".").pop()!;
    const body = await readReportObject(key);
    return body ? { name: shotName(key, i), type: Object.keys(SHOT_TYPES).find(k => SHOT_TYPES[k] === ext)!, body } : null;
  }));
  return shots.filter(s => s !== null);
}

export async function uploadShot(actor: AuthUser, body: unknown, type: string) {
  if (!config.storage.isConfigured) throw serviceUnavailable("File storage isn't set up, so screenshots can't be added.");
  const ext = SHOT_TYPES[type];
  if (!ext) throw badRequest("Screenshots must be PNG, JPG, WebP or GIF images.");
  if (!Buffer.isBuffer(body) || !body.length) throw badRequest("The screenshot is empty.");
  const key = `${shotPrefix(actor)}${newId()}.${ext}`;
  await putObject(key, body, type);
  return { key };
}

/** Hands the task to the AI in a new session: fresh from main, or on its branch when work already exists. */
async function begin(t: CodingTask, request?: string): Promise<CodingTask> {
  await endPreview(t.id); // it shows the work from before
  const left = t.budgetCents - spent(t);
  if (left < MIN_START) throw badRequest("The budget for this task is used up. Raise it first.");
  const work = { status: "working", problem: null, note: null, waitingSince: null } as const;
  try {
    const target = await targetOf(t);
    const own = target.kind === "own";
    const [shots, hints] = await Promise.all([loadShots(t.shotKeys), own ? "" : ai.technicalHints(`${t.title}\n${t.details}`)]);
    const onBranch = own ? Boolean(t.repos.own) : PREVIEWED.every(r => t.repos[r]);
    const session = await ai.startSession(t, {
      budgetCents: left,
      shots,
      target,
      // Kohda has a branch only when the task changed it.
      branches: onBranch ? Object.fromEntries(keysOf(t).filter(r => t.repos[r]).map(r => [r, branchOf(t)])) : {},
      text: names => [
        ai.taskText(t, names),
        onBranch && `## Already done\nEarlier work on this task is in the repos (you are on its branch).\n\n${t.summary ?? ""}`,
        request && `## Now\n${ai.changeText(request)}`,
        hints,
      ].filter(Boolean).join("\n\n"),
    });
    return await save(t, { ...work, sessionId: session.id, sessionRounds: 1, lastEventAt: null, outputId: null, earlierCostCents: spent(t), costCents: 0, log: line(t, request ? "The AI is working on your change" : "The AI started working") });
  } catch (e) {
    logger.warn("coding desk: session not started", { task: t.number, error: String((e as Error)?.message ?? e).slice(0, 300) });
    const why = e instanceof HttpError ? e.message : `Anthropic refused to start the task: ${String((e as Error)?.message ?? e).slice(0, 200)}`;
    return save(t, { status: "attention", problem: "start", note: why, sessionId: null, earlierCostCents: spent(t), costCents: 0 });
  }
}

/** A task whose plan was approved: the session that planned it builds it (it has read the code already). */
async function beginFromPlan(t: CodingTask, sessionId: string, planCost: number): Promise<CodingTask> {
  try {
    await ai.setBudget(sessionId, t.budgetCents);
    await ai.startBuild(sessionId, ai.taskText(t, t.shotKeys.map((k, i) => ai.uploadPath(shotName(k, i)))), isOwn(t));
  } catch (e) {
    // The planning session can't go on (ended, or Anthropic refused): build in a new one with the plan in the request.
    logger.info("coding desk: plan session can't build, starting a new one", { task: t.number, error: String((e as Error)?.message ?? e).slice(0, 200) });
    return begin(await save(t, { earlierCostCents: planCost }));
  }
  return save(t, {
    status: "working", problem: null, note: null, waitingSince: null, sessionId, sessionRounds: 1, outputId: null,
    lastEventAt: new Date().toISOString(), earlierCostCents: 0, costCents: planCost, log: line(t, "Plan approved. The AI started building it"),
  });
}

export async function create(actor: AuthUser, input: z.infer<typeof taskBody>) {
  needSetup(Boolean(input.repo && input.repo !== "hub"));
  if (input.shotKeys.some(k => !k.startsWith(shotPrefix(actor)))) throw badRequest("A screenshot couldn't be attached. Add it again.");
  const { planSessionId, repo, ...values } = input;
  const target = await resolveTarget(actor, repo);
  const where = target.kind === "own" ? { targetRepo: target.repo, targetBranch: target.branch, ownerUserId: actor.id } : {};
  let planCost = 0;
  if (planSessionId) {
    const [used] = await db().select({ id: codingTasks.id }).from(codingTasks).where(eq(codingTasks.sessionId, planSessionId));
    if (used) throw conflict("This plan already became a task. Build a new plan.");
    const session = await ai.getSession(planSessionId).catch(() => null);
    if (session?.metadata && !session.metadata.coding_plan) throw badRequest("Unknown plan.");
    // A plan read one codebase: it can't become a task for another.
    if (session?.metadata && (session.metadata.coding_repo ?? "") !== (where.targetRepo ?? "")) throw badRequest("This plan was made for another repository. Build the plan again.");
    planCost = Math.ceil(Number(session?.usage?.list_cost?.amount ?? 0));
    if (planCost > values.budgetCents - MIN_START) throw badRequest(`Planning already used $${(planCost / 100).toFixed(2)}. Set the budget higher than that to start.`);
  }
  const [row] = await db().insert(codingTasks).values({ ...values, ...where, plan: values.plan || null, doneWhen: values.doneWhen || null, id: newId(), createdBy: actor.email }).returning();
  return view(await (planSessionId ? beginFromPlan(row!, planSessionId, planCost) : begin(row!)));
}

async function again(t: CodingTask, text: string) {
  await endPreview(t.id); // it shows the work from before
  if (t.sessionId) {
    try {
      await ai.askAgain(t.sessionId, text, isOwn(t));
      return save(t, { status: "working", problem: null, note: null, waitingSince: null, sessionRounds: t.sessionRounds + 1, log: line(t, "The AI is working on your change") });
    } catch (e) {
      // Anthropic being down isn't a reason to start (and pay for) a new session; a session that's gone is.
      if (![400, 404, 409].includes((e as { status?: number }).status ?? 0)) throw new HttpError(502, "anthropic_error", "Anthropic didn't answer. Try again in a minute.");
      logger.info("coding desk: session can't continue, starting a new one", { task: t.number, error: String((e as Error)?.message ?? e).slice(0, 200) });
    }
  }
  return begin(t, text);
}

const OPEN = new Set(["checking", "ready", "attention"]);

/** "Ask for changes": the AI keeps working on the same branch. */
export const askForChanges = (actor: AuthUser, id: string, text: string) => act(id, async t => {
  if (t.status === "working") throw conflict("The AI is still working on this task. Ask when it's done.");
  if (!OPEN.has(t.status) || mergedAny(t)) throw conflict("This task is closed. Add a new one for more changes.");
  if (t.problem === "budget") throw conflict("The budget for this task is used up. Raise it first.");
  const requests = [...t.requests, { at: new Date().toISOString(), by: actor.email, text }];
  return again(await save(t, { requests }), text);
});

/** The button for a problem the AI can solve by itself (or a start that failed). */
export const retry = (id: string) => act(id, async t => {
  if (t.status !== "attention" || mergedAny(t)) throw conflict("There is nothing to try again.");
  const failed = (what: "checks" | "preview") => keysOf(t).some(r => t.repos[r]?.[what]?.state === "failed");
  if ((t.problem === "checks" && !failed("checks")) || (t.problem === "preview" && !failed("preview"))) throw conflict("Nothing failed that the AI could fix: the result just hasn't arrived. See the note on the task.");
  switch (t.problem) {
    case "start": return begin(t, t.requests.at(-1)?.text);
    case "stopped":
    case "empty": return again(t, "You stopped before the work was handed over. Finish the task, check it, and run submit.py.");
    case "checks": return again(t, `The automatic checks failed: ${t.note} Run the same checks, fix the cause, and submit again.`);
    case "preview": return again(t, `Vercel couldn't build the preview: ${t.note} Run the production build in the repo(s) concerned, fix the cause, and submit again.`);
    case "conflict": return again(t, `The live code changed in the same places since you started. In the repo(s) concerned run \`git fetch origin ${mainOf(t)}:refs/remotes/origin/${mainOf(t)}\` and \`git merge origin/${mainOf(t)}\`, resolve the conflicts so both changes keep working, run the checks, and submit again.`);
    case "github": {
      await targetOf(t); // still not connected: says so
      if (Object.keys(t.repos).length) return save(t, { status: "checking", problem: null, note: "Checking the pull request again.", waitingSince: new Date() });
      if (t.sessionId) return save(t, { status: "working", problem: null, note: null, waitingSince: null });
      return begin(t, t.requests.at(-1)?.text);
    }
    case "merge": return save(t, { status: "ready", problem: null, note: "Approve again to merge it." });
    default: throw conflict("This one can't be solved by trying again.");
  }
});

export const raiseBudget = (id: string, budgetCents: number) => act(id, async t => {
  if (t.status === "live" || t.status === "rejected" || t.status === "deploying") throw conflict("This task is closed.");
  if (budgetCents <= t.budgetCents) throw badRequest(`Enter more than the current $${(t.budgetCents / 100).toFixed(2)}.`);
  if (budgetCents <= spent(t)) throw badRequest(`$${(spent(t) / 100).toFixed(2)} is already used. Enter more than that.`);
  if (t.sessionId) await ai.setBudget(t.sessionId, budgetCents - t.earlierCostCents).catch(e => {
    throw new HttpError(502, "anthropic_error", `Anthropic didn't accept the new budget: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  });
  const resumed = t.status === "attention" && t.problem === "budget";
  return save(t, { budgetCents, ...(resumed ? { status: "working", problem: null, note: null, waitingSince: null } : {}), log: line(t, `Budget raised to $${(budgetCents / 100).toFixed(2)}`) });
});

/** "Reject": stops the AI, undoes its database change on the test database, closes the pull requests and removes
 * the branches. Nothing reached the live site. */
export const reject = (id: string) => act(id, async t => {
  if (t.status === "rejected") return t;
  if (t.status === "live" || t.status === "deploying" || mergedAny(t)) throw conflict("This task is already live. Add a new task to undo it.");
  if (t.sessionId && t.status === "working") await ai.interrupt(t.sessionId).catch(e => logger.warn("coding desk: interrupt failed", { task: t.number, error: String(e).slice(0, 200) }));
  // While the branch still exists (its migrations are read from it). A failure here never blocks the reject.
  const undone = isOwn(t) ? 0 : await undoTestDatabase(t).catch(e => {
    logger.warn("coding desk: test database not cleaned up", { task: t.number, error: String((e as Error)?.message ?? e).slice(0, 300) });
    return 0;
  });
  if (undone) t = await save(t, { log: line(t, "Test database change undone") });
  const ref = await refsOf(t).catch(() => null); // a gone GitHub connection doesn't block the reject
  if (ref) for (const repo of keysOf(t)) {
    const work = t.repos[repo];
    if (work?.pull) await github.closePull(ref(repo), work.pull.number);
    if (work) await github.deleteBranch(ref(repo), branchOf(t));
  }
  t = await endTaskSession(t);
  return save(t, { status: "rejected", problem: null, note: null, log: line(t, ref ? "Rejected" : "Rejected (close its pull request on GitHub yourself: the GitHub connection is gone)") });
});

// ---- Approve ----------------------------------------------------------------------------------------------

const mergedAny = (t: CodingTask) => keysOf(t).some(r => t.repos[r]?.merged);

/** What approving a task outside the task page needs: the commits being approved, and its warnings (Slack). */
export function approvalOf(t: CodingTask) {
  return {
    heads: Object.fromEntries(changed(t).map(r => [r, t.repos[r]!.head])) as z.infer<typeof approveBody>["heads"],
    databaseChange: changed(t).some(r => t.repos[r]!.files.some(f => MIGRATION.test(f.path))),
    cautions: cautions(t),
  };
}

/** The task's database change the live database hasn't run yet (name + SQL), for the admin or Kohda to look at.
 * Approve puts it live; `error` says when it can't (it changes or removes something that's already there). */
export async function databaseChange(id: string) {
  const t = await load(id);
  if (isOwn(t)) return { pending: [], error: null };
  const pending = await pendingMigrations(t);
  let error: string | null = null;
  try {
    pending.forEach(undoOf);
  } catch (e) {
    error = said(e);
  }
  return { pending: pending.map(({ name, sql }) => ({ name, sql })), error };
}

export const approve = (actor: AuthUser, id: string, input: z.infer<typeof approveBody>) => act(id, async before => {
  if (before.status !== "ready" && !(before.status === "attention" && WATCHED.includes(before.problem))) throw conflict("This task isn't waiting for approval.");
  let t = await evaluate(before); // the state right now, not what the page showed
  if (t.status !== "ready") throw conflict(t.note ?? "This task isn't ready to approve yet.");
  for (const repo of changed(t)) {
    if (input.heads[repo] !== t.repos[repo]!.head) throw conflict(`The task changed since you opened it. Look at the newest ${isOwn(t) ? "pull request" : "preview"}, then approve.`);
  }
  if (isOwn(t)) return approveOwn(actor, t);

  // The live database first, so the new code never runs without its tables. Additions only (checked before anything
  // runs), so the code that's live now keeps working with them.
  let added: Migration[] = [];
  try {
    added = await updateLiveDatabase(t);
  } catch (e) {
    await save(t, { note: said(e), log: line(t, `Couldn't update the live database: ${said(e)}`) });
    throw e instanceof HttpError ? e : new HttpError(502, "database_failed", `The live database couldn't be updated, so nothing was approved: ${said(e)}`);
  }
  const tables = added.length ? ` and updated the live database (${added.map(m => m.name).join(", ")})` : "";
  t = await save(t, { approvedBy: actor.email, approvedAt: new Date(), log: line(t, `Approved by ${actor.name}${tables}`) });
  for (const repo of changed(t)) {
    const work = t.repos[repo]!;
    if (work.merged) continue;
    try {
      const sha = await github.merge(repo as Repo, work.pull!.number, work.head, `${t.title} (desk #${t.number})`);
      t = await save(t, { repos: { ...t.repos, [repo]: { ...work, merged: sha, live: { state: "waiting" } } } });
    } catch (e) {
      const half = mergedAny(t) ? " Part of it is already merged and going live; press Approve again for the rest." : "";
      // Nothing merged: the live database goes back to how it was, and the task can be approved again later.
      let back = "";
      if (!mergedAny(t) && added.length) {
        back = await undoLiveDatabase(added).then(
          () => " The live database change was undone.",
          u => {
            logger.error("coding desk: live database change not undone", { task: t.number, error: String((u as Error)?.message ?? u).slice(0, 300) });
            return " The live database change couldn't be undone (its new tables stay, unused); approving again carries on.";
          });
      }
      await save(t, { note: `${said(e)}${half}${back}`, log: line(t, `Couldn't merge ${NAMES[repo]}: ${said(e)}${back}`) });
      throw new HttpError(502, "merge_failed", `${said(e)}${half}${back}`);
    }
  }
  for (const repo of REPOS) await github.deleteBranch(repo, branchOf(t)).catch(() => undefined);
  t = await endTaskSession(t);
  let kohda = "";
  if (kohdaChanged(t)) {
    kohda = (await deployKohda())
      ? " Render is deploying Kohda."
      : " Deploy Kohda on Render to put its part live (set CODING_KOHDA_DEPLOY_HOOK on the backend to do this by itself).";
    t = await save(t, { log: line(t, kohda.trim()) });
  }
  return save(t, { status: "deploying", problem: null, note: `Merged. Vercel is putting it live, usually within a few minutes.${kohda}`, waitingSince: new Date() });
});

/** Approve in an admin's own repo: merge the pull request into its default branch. That's the end of the task. */
async function approveOwn(actor: AuthUser, t: CodingTask): Promise<CodingTask> {
  const ref = await refsOf(t);
  const work = t.repos.own!;
  t = await save(t, { approvedBy: actor.email, approvedAt: new Date(), log: line(t, `Approved by ${actor.name}`) });
  let sha: string;
  try {
    sha = await github.merge(ref(OWN), work.pull!.number, work.head, `${t.title} (desk #${t.number})`);
  } catch (e) {
    const why = `GitHub didn't merge it: ${said(e)} You can finish it on the pull request.`;
    await park(t, "attention", why, "merge");
    throw new HttpError(502, "merge_failed", why);
  }
  t = await save(t, { repos: { own: { ...work, merged: sha } } });
  await github.deleteBranch(ref(OWN), branchOf(t)).catch(() => undefined);
  t = await endTaskSession(t);
  return park(t, "live", `Merged into ${mainOf(t)}.`);
}

// ---- Moving a task forward --------------------------------------------------------------------------------

const submission = z.object({
  summary: z.string().max(20_000),
  // Partial: a session that started before a repo was added doesn't hand that repo over (= unchanged).
  repos: z.partialRecord(z.enum([...REPOS, OWN]), z.object({
    base: z.string().regex(/^[0-9a-f]{40}$/),
    files: z.array(z.object({
      path: z.string().min(1).max(400),
      status: z.enum(["added", "changed", "deleted"]),
      mode: z.enum(["100644", "100755", "120000"]).optional(),
      content: z.string().optional(),
    })).max(400),
  })),
  /** What preview.py drew, or { note }: why there is none. Read by coding.drawn.ts. */
  preview: z.unknown().optional(),
});
/** Checked here too, not only by the AI's script: these would change how checks, previews and deployments run. */
export const isForbidden = (path: string, repo?: RepoKey) =>
  path.startsWith("/") || path.split("/").some(p => p === ".." || p === "." || p === "" || p.toLowerCase() === ".git") ||
  // An admin's own repo: only its workflows and secrets are off limits (its deployment files are theirs).
  (repo === OWN ? /^\.github(\/|$)/i.test(path) || (/^\.env/i.test(path) && path !== ".env.example") :
  /^(\.github(\/|$)|vercel\.(json|ts|js|mjs)$|\.vercel(\/|$)|render\.ya?ml$)/i.test(path) || (/^\.env/i.test(path) && path !== ".env.example") ||
  (repo === "kohda" && /^Dockerfile$/i.test(path)));

/** Puts what the AI handed over on the task's branch in each repo and opens the pull requests. */
async function publish(t: CodingTask, output: { id: string; text: string }, remark: string | null): Promise<CodingTask> {
  const parsed = z.string().transform((s, c) => { try { return JSON.parse(s) as unknown; } catch { c.addIssue({ code: "custom", message: "not JSON" }); return z.NEVER; } }).pipe(submission).safeParse(output.text);
  if (!parsed.success) return park(t, "attention", "The AI handed over its work in a form the desk can't read.", "empty", { outputId: output.id });
  const data = parsed.data;
  const keys = keysOf(t);
  const bad = keys.flatMap(r => (data.repos[r]?.files ?? []).map(f => [r, f.path] as const)).find(([r, p]) => isForbidden(p, r));
  if (bad) return park(t, "attention", `The AI tried to change ${bad[1]}, which coding tasks may not touch.`, "empty", { outputId: output.id });

  const branch = branchOf(t);
  const summary = remark ? `${data.summary}\n\nThe AI's own review still had a remark: ${remark}` : data.summary;
  const repos: CodingTask["repos"] = {};
  const at = await refsOf(t);
  for (const repo of keys) {
    const gh = at(repo);
    const { base: reported, files } = data.repos[repo] ?? { base: "", files: [] };
    const before = t.repos[repo];
    // Kohda unchanged: no branch and no pull request (it has no preview that would need one).
    if (!hasPreview(repo) && !files.length) {
      if (before?.pull) await github.closePull(gh, before.pull.number);
      if (before) await github.deleteBranch(gh, branch);
      continue;
    }
    const current = await github.branchHead(gh, branch);
    // Nothing to change here: the branch still exists (an empty commit), so the preview has its other half.
    if (!files.length && current && !before?.files.length) {
      repos[repo] = { ...before!, base: before?.base ?? reported, head: current, files: [] };
      continue;
    }
    const base = files.length ? reported : (before?.base ?? (await github.mainHead(gh)));
    if (files.length && !(await github.isOnMain(gh, base))) return park(t, "attention", `The AI's changes to ${nameIn(t, repo)} aren't based on the live code.`, "empty", { outputId: output.id });
    const parents = current ? [current, ...(before && before.base !== base ? [base] : [])] : [base];
    const head = await github.commit(gh, base, parents, `${t.title} (desk #${t.number})`, files);
    await github.pointBranch(gh, branch, head, Boolean(current));
    const work: RepoWork = { base, head, files: files.map(({ path, status }) => ({ path, status })), pull: before?.pull };
    if (files.length) {
      work.pull ??= await github.openPull(gh, branch, `${t.title} (desk #${t.number})`, `${summary}\n\n---\nCoding desk task #${t.number}. Approve or reject it in the Hub: ${config.appUrl}/admin-panel/coding/${t.id}`);
    } else if (work.pull) {
      await github.closePull(gh, work.pull.number);
      work.pull = undefined;
    }
    repos[repo] = work;
  }
  const none = await keepPreview(t.id, data.preview);
  const noted = none ? [NO_PREVIEW + none] : [];
  return save(t, {
    repos, summary, outputId: output.id, status: "checking", problem: null, waitingSince: new Date(),
    ...(isOwn(t)
      ? { note: "Pull request opened. Waiting for the repository's automatic checks, if it has any.", log: line(t, "Finished coding. Pull request opened, waiting for the repository's checks", ...noted) }
      : { note: "Running the automatic checks.", log: line(t, `Finished coding${repos.kohda ? " (Kohda too)" : ""}. Running the checks`, ...noted) }),
  });
}

/** While the AI works: progress, cost, and what happened when it stops. */
async function follow(t: CodingTask): Promise<CodingTask> {
  if (!t.sessionId) return since(t.updatedAt) > 2 * MINUTE ? park(t, "attention", "The AI never started on this task.", "start") : t;
  const { session, events, stop } = await ai.readSession(t.sessionId, t.lastEventAt);
  const lines = events.map(e => [e, ai.eventLine(e)] as const).filter((x): x is readonly [ai.AgentEvent, string] => Boolean(x[1]));
  const log = [...t.log];
  for (const [e, text] of lines) if (log.at(-1)?.text !== text) log.push({ at: e.processed_at ?? new Date().toISOString(), text });
  const idle = session.status === "idle" || session.status === "terminated";
  t = await save(t, {
    log: log.slice(-80),
    lastEventAt: events.at(-1)?.processed_at ?? t.lastEventAt,
    costCents: Math.max(t.costCents, Math.ceil(Number(session.usage?.list_cost?.amount ?? 0))),
    waitingSince: idle ? (t.waitingSince ?? new Date()) : null,
    note: null,
  });
  if (!idle || events.length >= 400) return t;

  const ended = session.status === "terminated" ? { sessionId: null, earlierCostCents: spent(t), costCents: 0 } : {};
  const round = session.outcome_evaluations?.[t.sessionRounds - 1];
  if (round?.result === "satisfied" || round?.result === "max_iterations_reached") {
    const output = await ai.newestOutput(t.sessionId!, t.outputId);
    if (output) return publish(Object.keys(ended).length ? await save(t, ended) : t, output, round.result === "satisfied" ? null : round.explanation);
    // Files show up a few seconds after the AI stops.
    return since(t.waitingSince) < MINUTE && session.status !== "terminated" ? t : park(t, "attention", "The AI finished without handing over a change. Its last message is in the progress list.", "empty", ended);
  }
  if (session.status === "terminated") return park(t, "attention", "The AI's session ended before the work was done.", "stopped", ended);
  if (round?.result === "failed" || round?.result === "interrupted") return park(t, "attention", `The AI stopped before the work was done.${round.explanation ? ` ${round.explanation.slice(0, 300)}` : ""}`, "stopped");
  // Right after a raise the session can still show the old stop, so the spend must really be at the limit.
  if (stop === "budget_reached" && spent(t) >= t.budgetCents - 2) return park(t, "attention", `The $${(t.budgetCents / 100).toFixed(2)} budget is used up and the work isn't finished. Raise it to let the AI continue.`, "budget");
  if (stop === "refusal") return park(t, "attention", "The AI declined to do this task. Describe it differently, or reject it.", "stopped");
  if (stop === "retries_exhausted") return park(t, "attention", "Anthropic's service kept failing, so the AI stopped.", "stopped");
  // Idle without a verdict: just created, or the review is about to start. Give it a few minutes.
  return since(t.waitingSince) > 5 * MINUTE ? park(t, "attention", "The AI stopped before the work was done.", "stopped") : t;
}

/** After the AI: checks and conflicts decide between checking, ready and attention. */
async function evaluate(t: CodingTask): Promise<CodingTask> {
  if (isOwn(t) && !t.repos.own) return t; // nothing handed over yet
  const repos = { ...t.repos };
  const conflicts: RepoKey[] = [];
  let settled = true;
  const at = await refsOf(t);
  const keys = keysOf(t);
  for (const repo of keys) {
    const work = repos[repo];
    if (!work) {
      if (hasPreview(repo)) return t;
      continue; // Kohda wasn't changed
    }
    if (work.merged) continue;
    const next: RepoWork = { ...work };
    if (work.files.length) {
      const pull = await github.readPull(at(repo), work.pull!.number);
      if (pull.merged) {
        repos[repo] = { ...work, merged: pull.merged, live: { state: "waiting" } };
        continue;
      }
      if (!pull.open) return park(t, "attention", `The pull request for ${nameIn(t, repo)} was closed on GitHub. Reject this task, or open it again there.`, "closed");
      next.head = pull.head;
      next.checks = await github.readChecks(at(repo), pull.head);
      if (repo === OWN) next.checks = ownChecks(next.checks, since(t.waitingSince));
      if (pull.mergeable === false) conflicts.push(repo);
      if (pull.mergeable === null) settled = false;
    }
    next.preview = hasPreview(repo) ? await github.readDeployment(at(repo), next.head) : undefined;
    repos[repo] = next;
  }
  const open = keys.filter(r => repos[r] && !repos[r]!.merged);
  const work = open.map(r => [r, repos[r]!] as const);
  if (isOwn(t) && changed(t).every(r => repos[r]!.merged)) return park(await endTaskSession(await save(t, { repos })), "live", "Merged on GitHub.");
  if (changed(t).every(r => repos[r]!.merged)) return save(t, { repos, status: "deploying", problem: null, note: "Merged on GitHub. Vercel is putting it live.", waitingSince: new Date() });

  const failedChecks = work.filter(([, w]) => w.checks?.state === "failed");
  if (failedChecks.length) return park(t, "attention", `The automatic checks found a problem in ${failedChecks.map(([r, w]) => `${nameIn(t, r)} (${w.checks!.note})`).join(" and ")}.`, "checks", { repos });
  if (conflicts.length) return park(t, "attention", `The live code of ${conflicts.map(r => nameIn(t, r)).join(" and ")} changed in the same places since the AI started.`, "conflict", { repos });

  const noChecks = work.some(([, w]) => w.files.length && w.checks?.state !== "passed");
  const look = (await previewPages(t.id)) ? "Open the preview, then approve." : "There is no preview of it: read the summary, then approve.";
  const kohdaNote = repos.kohda?.files.length ? " Kohda's part has no preview: its checks passed." : "";
  if (isOwn(t) && settled && !noChecks) {
    const none = repos.own?.checks?.note === "No automatic checks in this repo";
    return park(t, "ready", `${none ? "This repository has no automatic checks." : "Checks passed."} Look at the pull request, then approve to merge it into ${mainOf(t)}.`, null, { repos });
  }
  if (settled && !noChecks) return park(t, "ready", `Checks passed. ${look}${kohdaNote}`, null, { repos });
  if (since(t.waitingSince) > 30 * MINUTE) {
    const what = isOwn(t) ? "The repository's automatic checks haven't finished after 30 minutes. Look at the pull request on GitHub." : noChecks ? "The automatic checks haven't finished after 30 minutes. Are the ci.yml files on main, and is GitHub Actions on?" : "GitHub hasn't said after 30 minutes whether this can be merged. Look at the pull request on GitHub.";
    return park(t, "attention", what, "checks", { repos });
  }
  const waits = noChecks ? "running the automatic checks" : "finishing up";
  return save(t, { repos, status: "checking", problem: null, note: `${waits[0]!.toUpperCase()}${waits.slice(1)}.` });
}

/** After Approve: is the new version live? */
async function watchDeploy(t: CodingTask): Promise<CodingTask> {
  const repos = { ...t.repos };
  for (const repo of changed(t)) {
    const merged = repos[repo]!.merged!;
    repos[repo] = { ...repos[repo]!, live: repo === "kohda" ? await kohdaLive(merged) : await github.readDeployment(repo as Repo, merged) };
  }
  const states = changed(t).map(r => repos[r]!.live!.state);
  if (states.every(s => s === "passed")) return park(t, "live", "It's on the live site.", null, { repos });
  if (states.includes("failed")) return park(t, "attention", "Vercel couldn't put it live. The site still runs the previous version. Ask a developer to look at the deployment.", "deploy", { repos });
  if (since(t.waitingSince) > 45 * MINUTE) {
    const late = changed(t).filter(r => repos[r]!.live!.state !== "passed");
    const where = late.map(r => (r === "kohda" ? `Render (Kohda: ${repos.kohda!.live!.note ?? "not the new version yet"})` : `Vercel (${NAMES[r]})`)).join(" and ");
    return park(t, "attention", `It's merged, but it isn't confirmed live after 45 minutes. Check the deployment in ${where}.`, "deploy", { repos });
  }
  return save(t, { repos });
}

const SYNCED = ["working", "checking", "ready", "deploying", "attention"] as const;
const WATCHED: (Problem | null)[] = ["checks", "preview", "conflict", "closed"];

/** Brings one task up to date. Busy or failing: returns it as it is, with the reason in `note`. */
async function syncOne(seen: CodingTask): Promise<CodingTask> {
  if (!(SYNCED as readonly string[]).includes(seen.status)) return seen;
  const t = await claim(seen.id);
  if (!t) return load(seen.id);
  try {
    const at = { syncedAt: new Date() };
    await db().update(codingTasks).set(at).where(eq(codingTasks.id, t.id));
    if (t.status === "working") return await follow(t);
    if (t.status === "checking" || t.status === "ready" || (t.status === "attention" && WATCHED.includes(t.problem))) return await evaluate(t);
    if (t.status === "deploying" || t.problem === "deploy") return await watchDeploy(t);
    return t;
  } catch (e) {
    if (isOwn(t) && e instanceof HttpError && (e.code === "github_reconnect" || (e.code === "github_error" && github.githubStatus(e) === 401))) {
      return t.problem === "github" ? t : await park(t, "attention", "The GitHub connection this task uses is gone or needs a reconnect. Reconnect GitHub in Settings › App connections, then press Try again.", "github");
    }
    logger.warn("coding desk: sync failed", { task: t.number, error: String((e as Error)?.message ?? e).slice(0, 300) });
    const row = await load(t.id);
    return { ...row, note: said(e) };
  } finally {
    await release(t.id);
  }
}

/** Cron: every task something is happening on. */
export async function syncOpenTasks() {
  if (missingSettings(true).length) return { skipped: "not set up" };
  const hubReady = !missingSettings().length;
  const open = (await db().select().from(codingTasks).where(inArray(codingTasks.status, ["working", "checking", "deploying"])).limit(20))
    .filter(t => hubReady || isOwn(t));
  for (const t of open) await syncOne(t);
  const ended = await endOldPlans().catch(e => {
    logger.warn("coding desk: old plans not cleaned up", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    return 0;
  });
  return { synced: open.length, plansEnded: ended };
}

const DAY = 24 * 60 * MINUTE;
let plansCheckedAt = 0;
/** Plans that never became a task, a day on: their sessions (sandboxes) are deleted. Checked once an hour. */
async function endOldPlans() {
  if (Date.now() - plansCheckedAt < 60 * MINUTE) return 0;
  plansCheckedAt = Date.now();
  const { client } = await ai.anthropic();
  const list = (client.beta.sessions as unknown as { list(p: Record<string, unknown>): AsyncIterable<ai.Session & { created_at?: string }> }).list;
  const old: string[] = [];
  for await (const s of list.call(client.beta.sessions, { agent_id: config.coding.agentId, "created_at[lt]": new Date(Date.now() - DAY).toISOString(), "created_at[gt]": new Date(Date.now() - 14 * DAY).toISOString(), limit: 100 })) {
    if (s.metadata?.coding_plan) old.push(s.id);
    if (old.length >= 50) break;
  }
  if (!old.length) return 0;
  const tasks = new Set((await db().select({ id: codingTasks.sessionId }).from(codingTasks).where(inArray(codingTasks.sessionId, old))).map(r => r.id));
  let ended = 0;
  for (const id of old.filter(id => !tasks.has(id))) {
    await ai.endSession(id).then(() => ended++, e => logger.info("coding desk: old plan not ended", { error: String((e as Error)?.message ?? e).slice(0, 200) }));
  }
  return ended;
}
