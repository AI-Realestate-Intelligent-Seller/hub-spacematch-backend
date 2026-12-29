// Better Auth: email + password, email codes (verify account, sign in by code, reset password),
// database sessions in an http-only cookie. Mounted at /api/v1/auth/* (see auth.routes.ts).
import { createHmac } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";
import { config } from "../../config/index.js";
import { getOrm, resetDb } from "../../db/client.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { authCodeEmail } from "../../integrations/email/templates/auth-code.js";
import { logger } from "../../utils/logger.js";
import { cachedUserId, forgetSession, forgetUserSessions, redisRateLimitStorage, sessionCacheKey } from "../../integrations/cache/auth-cache.js";
import { redisConfigured } from "../../integrations/cache/redis.js";
import { findPasswordHashByEmail, findUserByEmail } from "../users/user.repository.js";
import * as userService from "../users/user.service.js";
import { users } from "../users/user.model.js";
import { accounts, rateLimits, sessions, verifications } from "./auth.model.js";

const DAY = 60 * 60 * 24;
const SESSION_CHANGES = new Set(["/change-password", "/revoke-session", "/revoke-sessions", "/revoke-other-sessions", "/update-user", "/change-email"]);

const CONNECTION_ERRORS = new Set(["CONNECTION_ENDED", "CONNECTION_CLOSED", "CONNECT_TIMEOUT", "ECONNRESET", "EPIPE", "57P01", "08003", "08006"]);

export function authConnectionError(error: unknown): string | undefined {
  for (let depth = 0; depth < 6 && error && typeof error === "object"; depth++) {
    const current = error as { code?: unknown; cause?: unknown };
    if (typeof current.code === "string" && CONNECTION_ERRORS.has(current.code)) return current.code;
    error = current.cause;
  }
}

type AuthClient = "hub" | "admin";

export function authClientFromHeaders(headers: Headers): AuthClient {
  return headers.get("x-spacematch-client") === "admin" ? "admin" : "hub";
}

function createAuth(database: ReturnType<typeof getOrm>, client: AuthClient) {
  if (!config.auth.secret) {
    throw new Error("AUTH_SECRET is empty. Generate one with: openssl rand -base64 32");
  }

  return betterAuth({
    appName: "SpaceMatch Hub",
    baseURL: config.apiUrl,
    basePath: config.auth.basePath,
    secret: client === "admin"
      ? createHmac("sha256", config.auth.secret).update("spacematch-admin-session").digest("hex")
      : config.auth.secret,
    // Frontend origins allowed to call auth endpoints with cookies.
    // Previews are opened on their own vercel.app address (test data only).
    trustedOrigins: [...config.cors.origins, ...(config.isPreview ? ["https://*.vercel.app"] : [])],

    logger: {
      level: "warn",
      log(level, _message, ...args: unknown[]) {
        // Auth adapter exceptions can contain bound SQL values, including bearer session tokens.
        const code = args.map(authConnectionError).find(Boolean);
        if (code) resetDb("authentication database connection lost", database);
        logger[level]("Better Auth reported an error", code ? { code } : undefined);
      },
    },

    database: drizzleAdapter(database, {
      provider: "pg",
      // Better Auth's models are user/session/account/verification/rateLimit; our tables are plural.
      schema: { user: users, session: sessions, account: accounts, verification: verifications, rateLimit: rateLimits },
    }),

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true, // must confirm the emailed code before the first sign-in
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
    },

    user: {
      // Hub columns on the users table. input:false = can't be set by the sign-up request.
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "agent", input: false },
        status: { type: "string", required: false, defaultValue: "active", input: false },
        phone: { type: "string", required: false },
        title: { type: "string", required: false, input: false },
        licenseNo: { type: "string", required: false, input: false },
      },
    },

    session: {
      // Sliding session: every visit (at most once a day) pushes expiry out again.
      expiresIn: config.auth.sessionIdleDays * DAY,
      updateAge: DAY,
    },

    rateLimit: {
      // Shared by every Vercel instance: in Redis when REDIS_URL is set (memory counter while Redis
      // is down), else in the database. On in production only.
      ...(redisConfigured() ? { customStorage: redisRateLimitStorage } : { storage: "database" as const }),
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
        "/email-otp/send-verification-otp": { window: 60, max: 3 },
        "/email-otp/request-password-reset": { window: 60, max: 3 },
      },
    },

    advanced: {
      cookiePrefix: client === "admin" ? "smadmin" : "smhub",
      // Behind Vercel's proxy the client IP is in x-forwarded-for (used by rate limits).
      ipAddress: { ipAddressHeaders: ["x-forwarded-for", "x-real-ip"] },
    },

    hooks: {
      before: createAuthMiddleware(async ctx => {
        // Signing up again with an email that has an account: say so. Better Auth would otherwise answer
        // "check your email" (to hide who has an account) and the code would never come.
        if (ctx.path === "/sign-up/email") {
          const email = (ctx.body as { email?: unknown } | undefined)?.email;
          if (typeof email === "string" && (await findUserByEmail(email.trim().toLowerCase()))) {
            throw new APIError("UNPROCESSABLE_ENTITY", { code: "USER_ALREADY_EXISTS", message: "An account with this email already exists. Continue to login." });
          }
          return;
        }
        // A new password must differ from the current one (password reset by code, and change password).
        const samePassword = new APIError("BAD_REQUEST", {
          code: "PASSWORD_REUSED",
          message: "Your new password must be different from your current password.",
        });
        if (ctx.path === "/email-otp/reset-password") {
          const body = ctx.body as { email?: string; password?: string } | undefined;
          if (!body?.email || !body.password) return;
          const hash = await findPasswordHashByEmail(body.email);
          if (hash && (await ctx.context.password.verify({ hash, password: body.password }))) throw samePassword;
        }
        if (ctx.path === "/change-password") {
          const body = ctx.body as { currentPassword?: string; newPassword?: string } | undefined;
          if (body?.newPassword && body.newPassword === body.currentPassword) throw samePassword;
        }
      }),
      // The signed-in user is cached in Redis for a minute (middlewares/auth.ts). Drop it as soon
      // as a sign-out, password change/reset or session revoke happens, not a minute later.
      after: createAuthMiddleware(async ctx => {
        // Signed up and confirmed their email with the code: welcome email (once).
        if (ctx.path === "/email-otp/verify-email") {
          const email = (ctx.body as { email?: string } | undefined)?.email;
          const user = email ? await findUserByEmail(email.trim().toLowerCase()) : undefined;
          if (user?.emailVerified) await userService.sendWelcome(user.id);
        }
        if (!redisConfigured()) return;
        const key = sessionCacheKey(client, ctx.headers?.get("cookie") ?? undefined);
        if (ctx.path === "/sign-out") {
          if (key) await forgetSession(key);
          return;
        }
        if (ctx.path === "/email-otp/reset-password") {
          const email = (ctx.body as { email?: string } | undefined)?.email;
          const user = email ? await findUserByEmail(email.trim().toLowerCase()) : undefined;
          if (user) await forgetUserSessions(user.id);
          return;
        }
        if (SESSION_CHANGES.has(ctx.path)) {
          const userId = ctx.context.session?.user.id ?? (key ? await cachedUserId(key) : undefined);
          if (userId) await forgetUserSessions(userId);
        }
      }),
    },

    databaseHooks: {
      user: {
        create: {
          // Sign-up gate: allowed domain or invitation; sets role from the invitation.
          before: async user => {
            const email = user.email.trim().toLowerCase();
            const decision = await userService.decideSignup(email);
            // 400, not 403: Better Auth turns a 403 here into a generic "check your email" success
            // (anti-enumeration), which would leave the person waiting for a code that never comes.
            if (!decision.allowed) {
              throw new APIError("BAD_REQUEST", { message: decision.reason, code: "SIGNUP_NOT_ALLOWED" });
            }
            return { data: { ...user, email, role: decision.role, status: "active" } };
          },
          after: async user => {
            await userService.onUserCreated(user.email);
          },
        },
      },
      session: {
        create: {
          // Removed users can't start a session (sign-in by password or code).
          before: async session => {
            const reason = await userService.checkCanSignIn(session.userId, client === "admin");
            if (reason) throw new APIError("FORBIDDEN", { message: reason });
          },
          after: async session => {
            await userService.recordLogin(session.userId);
          },
        },
      },
    },

    plugins: [
      emailOTP({
        otpLength: config.auth.otpLength,
        expiresIn: config.auth.otpExpiresInSeconds,
        allowedAttempts: config.auth.otpAllowedAttempts,
        storeOTP: "hashed",
        // Use 6-digit codes (like today's Hub) instead of verification links.
        overrideDefaultEmailVerification: true,
        sendVerificationOnSignUp: true,
        // "Sign in with a code" must never create an account (sign-up goes through the gate above).
        disableSignUp: true,
        sendVerificationOTP: async ({ email, otp, type }) => {
          // Awaited (not fire-and-forget) so serverless functions don't stop before the email leaves.
          const result = await sendMail(
            authCodeEmail(email, otp, type, Math.round(config.auth.otpExpiresInSeconds / 60)),
          );
          if (result.status === "failed") logger.warn("auth: code email failed", { type, to: email });
        },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
const instances = new Map<AuthClient, { database: ReturnType<typeof getOrm>; auth: Auth }>();

/** Created on first use so the server can still boot (and report health) without auth config. */
export function getAuth(client: AuthClient = "hub"): Auth {
  const database = getOrm();
  const existing = instances.get(client);
  if (existing?.database === database) return existing.auth;
  const auth = createAuth(database, client);
  instances.set(client, { database, auth });
  return auth;
}
