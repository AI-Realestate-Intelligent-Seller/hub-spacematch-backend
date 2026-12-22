// Coding desk "Build plan": before a task starts, the AI reads the code (changing nothing) and writes a short plan
// for the admin. The New task form shows its progress, then the plan; "Start the task" sends the approved plan to
// the same session (coding.service.ts create → beginFromPlan), so the build doesn't read the code again and the
// plan's cost counts toward the task's budget. Changing the request and planning again continues the same session
// when it can (same model and screenshots); otherwise a new one starts.
//
// Nothing is stored until the task starts: the page keeps the session id. A plan that never becomes a task costs
// at most PLAN_CAP_CENTS, which is not counted on the desk.
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, HttpError, notFound } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import * as ai from "./coding.agent.js";
import { codingTasks } from "./coding.model.js";
import { loadShots, needSetup, shotName, shotPrefix, taskBody } from "./coding.service.js";
import { resolveTarget } from "./coding.repos.js";

/** Most one plan (all its rounds) may cost. */
export const PLAN_CAP_CENTS = 200;
/** After the AI stops, how long to wait for its plan file to show up. */
const FILE_WAIT_MS = 45_000;

export const planBody = taskBody.pick({ title: true, details: true, doneWhen: true, model: true, budgetCents: true, shotKeys: true, repo: true })
  .extend({ sessionId: z.string().regex(/^[\w-]{10,80}$/, "Unknown plan.").optional() })
  .strict();
export const planSession = z.string().regex(/^[\w-]{10,80}$/, "Unknown plan.");
export const planFile = z.string().regex(/^plan-\d{9,12}\.md$/, "Unknown plan.");

export type PlanStage = "starting" | "reading" | "writing" | "ready" | "failed";
export type PlanStatus = {
  stage: PlanStage;
  /** What's happening right now, in a few words. */
  note: string;
  /** The latest progress lines, oldest first. */
  steps: string[];
  filesRead: number;
  costCents: number;
  plan?: string;
  error?: string;
};

/** A session started for one model, set of screenshots and repo can only plan again for the same ones. */
const fingerprint = (model: string, shotKeys: string[], repo = "") => createHash("sha256").update(`${model}|${shotKeys.join(",")}${repo ? `|${repo}` : ""}`).digest("hex").slice(0, 16);
const costOf = (s: ai.Session) => Math.ceil(Number(s.usage?.list_cost?.amount ?? 0));
const isTask = async (sessionId: string) => (await getOrm().select({ id: codingTasks.id }).from(codingTasks).where(eq(codingTasks.sessionId, sessionId))).length > 0;

async function planOnly(sessionId: string) {
  if (await isTask(sessionId)) throw conflict("This plan already became a task.");
}

/** "Build plan" (and "Update plan"): → { sessionId, file } for the page to follow. */
export async function startPlan(actor: AuthUser, input: z.infer<typeof planBody>) {
  const target = await resolveTarget(actor, input.repo);
  needSetup(target.kind === "own");
  if (input.shotKeys.some(k => !k.startsWith(shotPrefix(actor)))) throw badRequest("A screenshot couldn't be attached. Add it again.");
  const file = ai.planFileName();
  const fp = fingerprint(input.model, input.shotKeys, target.kind === "own" ? target.repo : "");
  const request = (shots: string[]) => ai.taskText({ title: input.title, details: input.details, doneWhen: input.doneWhen || null }, shots);

  if (input.sessionId) {
    await planOnly(input.sessionId);
    const round = await ai.readPlanRound(input.sessionId).catch(() => null);
    const s = round?.session;
    if (s && s.status === "idle" && s.metadata?.coding_plan && s.metadata.fp === fp && round.stop !== "budget_reached" && costOf(s) < PLAN_CAP_CENTS - 20) {
      try {
        await ai.askPlanAgain(s.id, ai.planRequest(request(input.shotKeys.map((k, i) => ai.uploadPath(shotName(k, i)))), file, true));
        return { sessionId: s.id, file };
      } catch (e) {
        logger.info("coding desk: plan session can't continue, starting a new one", { error: String((e as Error)?.message ?? e).slice(0, 200) });
      }
    }
    // The old plan is no longer wanted (another repo, model or screenshots, or it can't go on): its sandbox goes.
    if (s?.metadata?.coding_plan) await ai.endSession(s.id).catch(() => undefined);
  }

  try {
    const [shots, hints] = await Promise.all([loadShots(input.shotKeys), target.kind === "own" ? "" : ai.technicalHints(`${input.title}\n${input.details}`)]);
    const session = await ai.startSession({ model: input.model, title: input.title }, {
      budgetCents: Math.min(PLAN_CAP_CENTS, input.budgetCents),
      shots,
      branches: {},
      target,
      plan: { metadata: { fp } },
      text: names => ai.planRequest([request(names), hints].filter(Boolean).join("\n\n"), file, false),
    });
    return { sessionId: session.id, file };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    logger.warn("coding desk: plan not started", { error: String((e as Error)?.message ?? e).slice(0, 300) });
    throw new HttpError(502, "anthropic_error", `Anthropic didn't start the plan: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
}

/** Where the plan is; the page asks every few seconds until it's ready or failed. */
export async function planStatus(sessionId: string, file: string): Promise<PlanStatus> {
  needSetup(true);
  await planOnly(sessionId);
  let round: Awaited<ReturnType<typeof ai.readPlanRound>>;
  try {
    round = await ai.readPlanRound(sessionId);
  } catch (e) {
    if ((e as { status?: number }).status === 404) throw notFound("That plan is gone. Build the plan again.");
    throw new HttpError(502, "anthropic_error", "Anthropic didn't answer. Still trying…");
  }
  const { session, events, stop, idleAt } = round;
  if (session.metadata && !session.metadata.coding_plan) throw notFound("Unknown plan.");

  const steps: string[] = [];
  for (const line of events.map(ai.planLine)) if (line && steps.at(-1) !== line) steps.push(line);
  const read = new Set(events.filter(e => e.type === "agent.tool_use" && e.name === "read").map(e => String(e.input?.file_path ?? e.input?.path ?? "")));
  const writing = events.some(e => e.type === "agent.tool_use" && e.name === "write" && String(e.input?.file_path ?? e.input?.path ?? "").includes("/outputs/"));
  const base = { steps: steps.slice(-6), filesRead: read.size, costCents: costOf(session) };
  const failed = (error: string): PlanStatus => ({ ...base, stage: "failed", note: "The plan wasn't finished", error });

  if (session.status === "terminated") return failed("The AI's session ended before the plan was written. Build the plan again.");
  // Idle from an earlier round doesn't count: only an idle event after our latest message ends this round.
  if (!(session.status === "idle" && idleAt)) {
    if (!events.length) return { ...base, stage: "starting", note: "Starting the AI and copying the code" };
    if (writing) return { ...base, stage: "writing", note: "Writing up the plan" };
    return { ...base, stage: "reading", note: read.size ? `Reading the code (${read.size} file${read.size === 1 ? "" : "s"} so far)` : "Finding where this goes in the code" };
  }
  if (stop === "budget_reached") return failed(`Planning reached its $${(PLAN_CAP_CENTS / 100).toFixed(2)} limit before the plan was written. Shorten the request or split it, then build the plan again.`);
  if (stop === "refusal") return failed("The AI declined to plan this. Describe it differently.");
  if (stop === "retries_exhausted") return failed("Anthropic's service kept failing. Build the plan again in a minute.");

  const plan = await ai.readPlanFile(sessionId, file);
  if (plan) return { ...base, stage: "ready", note: "Plan ready", plan };
  // The file shows up a few seconds after the AI stops.
  if (Date.now() - Date.parse(idleAt) < FILE_WAIT_MS) return { ...base, stage: "writing", note: "Writing up the plan" };
  // No file, but the plan may be in its last message.
  const last = [...events].reverse().find(e => e.type === "agent.message");
  const text = (last?.content ?? []).map(b => b.text ?? "").join("\n").trim();
  if (text.length > 120) return { ...base, stage: "ready", note: "Plan ready", plan: text };
  return failed("The AI finished without writing a plan. Build the plan again.");
}

/** The form was closed or the request changed: stop paying for a plan nobody will read, and delete its sandbox. */
export async function stopPlan(sessionId: string) {
  needSetup(true);
  if (await isTask(sessionId)) return { stopped: false };
  const s = await ai.getSession(sessionId).catch(() => null);
  if (!s || (s.metadata && !s.metadata.coding_plan)) return { stopped: false };
  await ai.endSession(sessionId).catch(async e => {
    logger.info("coding desk: plan session not deleted, stopping it", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    if (s.status === "running" || s.status === "rescheduling") await ai.interrupt(sessionId).catch(() => undefined);
  });
  return { stopped: true };
}
