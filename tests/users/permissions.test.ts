// tsx --test tests/users/permissions.test.ts — role permissions (pure).
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { can, canManageRole, defaultsFor, overridesFrom, PERMISSIONS, permissionsFor, setCurrentOverrides } from "../../src/shared/permissions.js";

afterEach(() => setCurrentOverrides({}));

test("nothing saved: roles can do what they could before permissions existed", () => {
  assert.ok(can({ role: "ops" }, "desk.manage"));
  assert.ok(!can({ role: "ops" }, "desk.delete"));
  assert.ok(!can({ role: "ops" }, "admin_panel.open"));
  assert.deepEqual(permissionsFor("agent"), []);
  assert.deepEqual(permissionsFor("broker"), []);
  assert.deepEqual(permissionsFor("admin"), PERMISSIONS);
});

test("saving a role's list takes effect, both adding and removing", () => {
  const chosen = [...defaultsFor("ops").filter(p => p !== "desk.manage"), "desk.delete" as const];
  const saved = overridesFrom("ops", chosen);
  assert.deepEqual(saved, { "desk.manage": false, "desk.delete": true }); // only the differences are stored
  setCurrentOverrides({ ops: saved });
  assert.deepEqual(new Set(permissionsFor("ops")), new Set(chosen));
  assert.deepEqual(permissionsFor("agent"), []);
});

test("an admin can't be locked out by a saved value", () => {
  setCurrentOverrides({ admin: { "desk.manage": false } });
  assert.ok(can({ role: "admin" }, "desk.manage"));
});

test("nobody can hand out more than they have", () => {
  assert.ok(canManageRole({ role: "ops" }, "ops"));
  assert.ok(canManageRole({ role: "broker" }, "agent")); // brokers invite agents
  assert.ok(!canManageRole({ role: "ops" }, "admin"));
  setCurrentOverrides({ agent: { "users.manage": true } });
  assert.ok(!canManageRole({ role: "agent" }, "ops"));
  assert.ok(canManageRole({ role: "admin" }, "admin"));
});
