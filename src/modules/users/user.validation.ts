import { z } from "zod";
import { ROLES } from "../../types/auth.js";
import { LANGUAGE_CODES } from "../../shared/languages.js";

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
/** Languages Kohda uses with them, first choice first (at least one). */
const languages = z.array(z.enum(LANGUAGE_CODES, { error: "Pick languages from the list." })).min(1, "Pick at least one language.").max(LANGUAGE_CODES.length).optional();

export const updateMeBody = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    phone: optionalText(40),
    title: optionalText(120),
    licenseNo: optionalText(60),
    bio: optionalText(2000),
    brokerageName: optionalText(160),
    brokeragePhone: optionalText(40),
    preferredLanguages: languages,
  })
  .strict();

export const listUsersQuery = z.object({
  role: z.enum(ROLES).optional(),
  status: z.enum(["active", "removed"]).optional(),
});

export const userIdParams = z.object({ id: z.string().min(1).max(64) });

export const adminUpdateUserBody = z
  .object({
    role: z.enum(ROLES).optional(),
    status: z.enum(["active", "removed"]).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    phone: optionalText(40),
    title: optionalText(120),
    licenseNo: optionalText(60),
    bio: optionalText(2000),
    driveFolderId: optionalText(200),
    brokerId: z.string().min(1).max(64).nullable().optional(), // admin: put an agent under a broker (active), or null
    brokerageName: optionalText(160),
    brokeragePhone: optionalText(40),
  })
  .strict()
  .refine(v => Object.keys(v).length > 0, { message: "Nothing to update." });

export const inviteBody = z
  .object({
    email: z.email().transform(v => v.trim().toLowerCase()),
    role: z.enum(ROLES).default("guest"),
    name: z.string().trim().max(120).optional(),
    note: z.string().trim().max(500).optional(),
    brokerId: z.string().min(1).max(64).optional(), // agents only: join under this broker
  })
  .strict();

export const invitationEmailParams = z.object({ email: z.email().transform(v => v.toLowerCase()) });

export const onboardingBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().min(1).max(40),
    title: optionalText(120),
    licenseNo: z.string({ error: "Add your license number." }).trim().min(3, "Add your license number.").max(60),
    bio: optionalText(2000),
    // Self sign-up chooses agent or broker here (ignored once onboarded, and for admin/ops/guest).
    accountType: z.enum(["agent", "broker"]).optional(),
    // Optional brokerage: agents pick their broker (the broker approves) and/or give the office number.
    brokerId: z.string().min(1).max(64).nullable().optional(),
    brokerageName: optionalText(160),
    brokeragePhone: optionalText(40),
    preferredLanguages: languages,
  })
  .strict();

export const accessTokenParams = z.object({ token: z.string().min(20).max(100) });
export const acceptLinkBody = z.object({ password: z.string().min(8, "Use at least 8 characters.").max(128) }).strict();

export const deletionRequestBody = z.object({ reason: z.string().trim().max(500, "Keep the reason under 500 characters.").optional() }).strict();
export const permanentDeleteBody = z.object({ confirmEmail: z.string().trim().min(1, "Type their email to confirm.").max(254) }).strict();
export const viewAsEndBody = z.object({ token: z.string().max(100), reason: z.enum(["closed", "ended"]).optional() });
