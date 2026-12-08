// Fields our middlewares add to every request.
import type { AuthUser } from "./auth.js";

declare global {
  namespace Express {
    interface Request {
      /** Set by the request-id middleware; echoed back in the x-request-id header. */
      id: string;
      /** Set by the auth middleware once authentication is in place. */
      user?: AuthUser;
      /** Set when an admin is viewing this account ("View as", read-only); req.user is the viewed account. */
      viewAs?: { sessionId: string; adminId: string; adminEmail: string };
    }
  }
}

export {};
