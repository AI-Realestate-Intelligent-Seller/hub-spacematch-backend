// Kohda's half of going live. Kohda runs on Render with autoDeploy off, so after Approve merges a Kohda change the desk
// calls Render's deploy hook (CODING_KOHDA_DEPLOY_HOOK), then watches Kohda's GET /health: Render tells the running
// service its commit (RENDER_GIT_COMMIT), and Kohda reports it there. Live = the running commit includes the merge.
import { config } from "../../config/index.js";
import { logger } from "../../utils/logger.js";
import * as github from "./coding.github.js";
import type { Check } from "./coding.model.js";

/** Asks Render to deploy Kohda's main. False when there's no hook (someone deploys by hand) or Render refused. */
export async function deployKohda(): Promise<boolean> {
  const hook = config.coding.kohdaDeployHook;
  if (!hook) return false;
  try {
    const res = await fetch(hook, { method: "POST", signal: AbortSignal.timeout(20_000) });
    if (res.ok) return true;
    logger.warn("coding desk: Render refused the Kohda deploy hook", { status: res.status });
  } catch (e) {
    logger.warn("coding desk: Render's deploy hook didn't answer", { error: String((e as Error)?.message ?? e).slice(0, 200) });
  }
  return false;
}

/** Is the Kohda that's running now built from `merged` (or newer)? */
export async function kohdaLive(merged: string): Promise<Check> {
  const url = config.kohda.url;
  if (!url) return { state: "waiting", note: "KOHDA_URL isn't set on the backend, so the desk can't see which version of Kohda is running." };
  let running: string | undefined;
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(10_000) });
    running = ((await res.json().catch(() => ({}))) as { commit?: string }).commit;
  } catch {
    return { state: "waiting", note: "Kohda isn't answering (it may be restarting)." };
  }
  if (!running) return { state: "waiting", note: "Kohda doesn't report its version (it isn't running on Render)." };
  if (running === merged) return { state: "passed" };
  return (await github.contains("kohda", merged, running)) ? { state: "passed" } : { state: "waiting", note: "Render hasn't finished deploying the new version yet." };
}
