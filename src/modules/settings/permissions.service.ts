// Admin panel › Permissions: reads and saves what each role may do (the rules are in shared/permissions.ts).
import { z } from "zod";
import {
  ADMIN_ONLY, defaultsFor, type Overrides, overridesFrom, type Permission, PERMISSION_GROUPS, PERMISSIONS, permissionsFor, setCurrentOverrides,
} from "../../shared/permissions.js";
import { ROLES } from "../../types/auth.js";
import { getSetting, setSetting } from "./setting.service.js";

const key = "auth:rolePermissions";
/** Another server instance picks up a change within this long; the one that saved it, at once. */
const FRESH_MS = 10_000;
let loadedAt = 0;
let loading: Promise<void> | undefined;

async function read() {
  setCurrentOverrides(await getSetting<Overrides>(key, {}));
  loadedAt = Date.now();
}

/** Before any can() check: requireAuth, cron tasks and background jobs call this. */
export async function loadPermissions(): Promise<void> {
  if (Date.now() - loadedAt < FRESH_MS) return;
  loading ??= read().finally(() => { loading = undefined; });
  await loading;
}

export const editableRole = z.enum(["ops", "agent", "broker", "guest"]);
export const rolePermissionsInput = z.object({ permissions: z.array(z.enum(PERMISSIONS as [Permission, ...Permission[]])).max(PERMISSIONS.length) }).strict();

export async function listPermissions() {
  await read();
  return {
    groups: Object.entries(PERMISSION_GROUPS).map(([label, items]) => ({
      label, permissions: Object.entries(items).map(([id, d]) => ({ id, label: d.label, description: d.description })),
    })),
    roles: ROLES.map(role => ({ role, locked: role === "admin", permissions: permissionsFor(role), defaults: defaultsFor(role) })),
    adminOnly: ADMIN_ONLY,
  };
}

export async function saveRolePermissions(role: z.infer<typeof editableRole>, permissions: Permission[], updatedBy: string) {
  const saved = await getSetting<Overrides>(key, {});
  await setSetting(key, { ...saved, [role]: overridesFrom(role, permissions) }, updatedBy);
  return listPermissions();
}
