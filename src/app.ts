// Builds the Express app. Kept separate from server.ts so tests (and Vercel)
// can import the app without opening a port.
import cors from "cors";
import express, { type Express, type RequestHandler } from "express";
import helmetExport from "helmet";
import { config } from "./config/index.js";
import { apiCache } from "./middlewares/api-cache.js";
import { errorHandler } from "./middlewares/error-handler.js";
import { notFoundHandler } from "./middlewares/not-found.js";
import { requestId } from "./middlewares/request-id.js";
import { requestLogger } from "./middlewares/request-logger.js";
import { requestTimeout } from "./middlewares/request-timeout.js";
import { authHandler } from "./modules/auth/auth.routes.js";
import { moduleRoutes } from "./modules/index.js";
import { cardWebhookRoute } from "./modules/card-payments/card-payment.routes.js";
import { kohdaServerRoutes } from "./modules/kohda-connect/kohda-connect.server.js";
import { slackRoutes } from "./modules/slack/slack.routes.js";
import { deskPreviewRoutes } from "./modules/coding/coding.preview.js";

type HelmetFactory = () => RequestHandler;

// Keep the import static for Vercel's file tracer and handle CommonJS interop.
function createHelmetMiddleware(helmet: HelmetFactory | { default: HelmetFactory }) {
  return (typeof helmet === "function" ? helmet : helmet.default)();
}

export function createApp(): Express {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", 1); // behind Vercel's proxy: real client IP for rate limits

  app.use(requestId);
  app.use(requestLogger);
  app.use(requestTimeout);
  app.use(createHelmetMiddleware(helmetExport));
  const hubCors = cors({
    origin: config.cors.origins,
    credentials: true, // auth cookies
  });
  // The website's "Trusted Local Pros" widget: the pros list and the contact unlock, from the
  // company website too, never with cookies.
  const websiteCors = cors({ origin: [...config.cors.origins, ...config.cors.website], methods: ["GET", "POST"], credentials: false });
  const WEBSITE_PATHS = new Set(["/api/v1/public/pros", "/api/v1/public/pro-contact"]);
  app.use((req, res, next) => (WEBSITE_PATHS.has(req.path.replace(/\/$/, "")) ? websiteCors : hubCors)(req, res, next));
  // Better Auth reads the raw body itself, so it is mounted before express.json().
  // A "View as" tab never talks to sign-in (its sign-out would end the admin's own admin-panel session).
  app.all("/api/v1/auth/{*any}", (req, res, next) => {
    if (req.headers["x-view-as"]) {
      res.status(403).json({ error: { code: "forbidden", message: "You're viewing an account (view only). Close the tab to end it." } });
      return;
    }
    next();
  }, authHandler);

  // Stripe signs the exact bytes it sends, so its webhook gets the raw body (before express.json()).
  app.use("/api/v1/card-payments/webhook", cardWebhookRoute);
  // Slack signs the exact bytes too (events and button clicks).
  app.use("/api/v1/slack", slackRoutes);
  // So does Kohda's server, for people chatting in Slack.
  app.use("/api/v1/kohda-connect/server", kohdaServerRoutes);
  // Coding desk previews only: the one-click sign-in (coding.preview.ts). Not cached; 404 outside previews.
  app.use("/api/v1/desk-preview", deskPreviewRoutes);

  // Knowledge documents an admin uploads (Kohda RAG) come as base64 JSON: up to 8 MB files, only on that one route.
  const json = express.json({ limit: "1mb" });
  const bigJson = express.json({ limit: "12mb" });
  // A question to Kohda can be any length too.
  // Also files Kohda's sandbox made (POST /assistant/files, up to 8 MB as base64).
  const big = new Set(["/api/v1/assistant/admin/rag/documents/upload", "/api/v1/assistant/files", "/api/v1/assistant/ask"]);
  // And MLS PDFs or screenshots an agent adds to fill a listing's facts (launch-desk module).
  const readMls = /^\/api\/v1\/listings\/[^/]+\/launch\/read-mls$/;
  app.use((req, res, next) => (big.has(req.path) || readMls.test(req.path) ? bigJson : json)(req, res, next));

  app.use("/api/v1", apiCache, moduleRoutes()); // Redis response cache (optional; see middlewares/api-cache.ts)

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
export default app;
