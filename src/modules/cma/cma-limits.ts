// Monthly CMA limits, switchable by admins (Admin › Listings › CMA limits). Stored in app_settings.
// On: each agent gets agentCap new CMAs a month and the team teamCap; past that a request waits for an
// admin to Approve or Decline. Off: unlimited, and nothing waits for approval.
import { z } from "zod";
import { getSetting, setSetting } from "../settings/setting.service.js";

const KEY = "cma:limits";

// Viktor's numbers (2026-11-24/25): 4 per agent per month, 80 for the team.
export const DEFAULT_CMA_LIMITS = { enabled: true, agentCap: 4, teamCap: 80 };

export const cmaLimitsInput = z.object({
  enabled: z.boolean(),
  agentCap: z.number().int().min(1, "Each agent needs at least 1 CMA a month.").max(500),
  teamCap: z.number().int().min(1, "The team needs at least 1 CMA a month.").max(5000),
}).refine(v => v.teamCap >= v.agentCap, { message: "The team limit can't be lower than one agent's limit.", path: ["teamCap"] });

export type CmaLimits = z.infer<typeof cmaLimitsInput>;

export async function getCmaLimits(): Promise<CmaLimits> {
  const saved = await getSetting<Partial<CmaLimits>>(KEY, {});
  return { ...DEFAULT_CMA_LIMITS, ...saved };
}

export async function saveCmaLimits(limits: CmaLimits, by: string): Promise<CmaLimits> {
  await setSetting(KEY, limits, by);
  return limits;
}
