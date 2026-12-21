// Monthly CMA limits: who waits for approval, and what admins may save.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cmaLimitsInput, DEFAULT_CMA_LIMITS } from "../../src/modules/cma/cma-limits.js";
import { type CmaQuota, overLimitNote } from "../../src/modules/cma/cma.service.js";
import type { AuthUser } from "../../src/types/auth.js";

const agent = { id: "u1", email: "a@x.com", name: "Ana Agent", role: "agent" } as AuthUser;
const admin = { ...agent, role: "admin" } as AuthUser;
const quota = (q: Partial<CmaQuota>): CmaQuota => ({ limitsOn: true, agentUsed: 0, agentCap: 4, teamUsed: 0, teamCap: 80, pendingApproval: 0, ...q });

test("defaults are Viktor's numbers: on, 4 per agent, 80 for the team", () => {
  assert.deepEqual(DEFAULT_CMA_LIMITS, { enabled: true, agentCap: 4, teamCap: 80 });
});

test("under the limit goes ahead", () => {
  assert.equal(overLimitNote(agent, quota({ agentUsed: 3, teamUsed: 79 }), "Ana Agent"), null);
});

test("the agent's 5th CMA in a month waits for approval", () => {
  assert.match(overLimitNote(agent, quota({ agentUsed: 4 }), "Ana Agent") ?? "", /Ana Agent has used 4 of 4 CMAs this month/);
});

test("team limit wins over the agent's own count", () => {
  assert.match(overLimitNote(agent, quota({ agentUsed: 1, teamUsed: 80 }), "Ana Agent") ?? "", /Team limit reached \(80/);
});

test("limits off: unlimited, nothing waits", () => {
  assert.equal(overLimitNote(agent, quota({ limitsOn: false, agentUsed: 50, teamUsed: 500 }), "Ana Agent"), null);
});

test("admins are never limited", () => {
  assert.equal(overLimitNote(admin, quota({ agentUsed: 9, teamUsed: 99 }), "Ana Agent"), null);
});

test("saved limits are checked", () => {
  assert.ok(cmaLimitsInput.safeParse({ enabled: false, agentCap: 4, teamCap: 80 }).success);
  assert.equal(cmaLimitsInput.safeParse({ enabled: true, agentCap: 0, teamCap: 80 }).success, false);
  assert.equal(cmaLimitsInput.safeParse({ enabled: true, agentCap: 10, teamCap: 5 }).success, false);
  assert.equal(cmaLimitsInput.safeParse({ enabled: "yes", agentCap: 4, teamCap: 80 }).success, false);
});
