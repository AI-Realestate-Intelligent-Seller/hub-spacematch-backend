// Answers any request that takes too long with a clear error, instead of leaving the browser
// waiting forever. A request this slow almost always means dead database connections, so they
// are replaced too and the next request works again (no server restart needed).
import type { NextFunction, Request, Response } from "express";
import { resetDb } from "../db/client.js";
import { logger } from "../utils/logger.js";

export const REQUEST_TIMEOUT_MS = 20_000;
/** Routes that read social links through the Reels service can take minutes (its guide: 300 s),
 *  and the team Today refresh, which reads Lofty for several agents in a row. */
const LONG_ROUTES = [
  /\/social\/fetch$/, /\/cron\//, /^\/api\/v1\/today\/refresh$/, /^\/api\/v1\/dotloop\/sync$/, // team Today refresh reads several agents
  /^\/api\/v1\/assistant\/(ask|threads\/[^/]+\/confirm|uploads\/from-drive)$/, // Kohda: several model calls and lookups (its proxy waits up to 170 s)
  // Kohda's media: a song (ElevenLabs Music, up to 200 s), an image (OpenAI/Gemini), read-aloud (slower in Urdu), sandbox files, downloads
  /^\/api\/v1\/assistant\/(audio|images|speak|files|uploads\/[^/]+\/download)$/,
  /^\/api\/v1\/kohda-connect\/slack\/[^/]+\/welcome$/, // a Slack message to each person
  /^\/api\/v1\/kohda-connect\/server\/slack-(event|action)$/, // a Coding desk step from Slack
  /^\/api\/v1\/listings\/[^/]+\/launch\/(draft|read-mls)$/, // Launch desk: one AI answer (copy draft, facts from MLS)
  /^\/api\/v1\/listings\/[^/]+\/hand-deliver$/, // county records for the nearest homes (up to 100 s)
  /^\/api\/v1\/coding\//, // Coding desk: talks to Anthropic and GitHub
];
const LONG_TIMEOUT_MS = 300_000;

export function requestTimeout(req: Request, res: Response, next: NextFunction) {
  const ms = LONG_ROUTES.some(r => r.test(req.path)) ? LONG_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
  const timer = setTimeout(() => {
    if (res.headersSent) return;
    logger.error("request timed out", { requestId: req.id, method: req.method, path: req.path, ms });
    resetDb(`request timed out: ${req.method} ${req.path}`);
    res.status(503).json({
      error: {
        code: "timeout",
        message: "The server took too long to answer. Please try again.",
        requestId: req.id,
      },
    });
  }, ms);
  const done = () => clearTimeout(timer);
  res.on("finish", done);
  res.on("close", done);
  next();
}
