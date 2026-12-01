// HTTP only: validate input, call the service, send the result.
import type { Request, Response } from "express";
import type { AuthUser } from "../../types/auth.js";
import { unauthorized } from "../../utils/http-error.js";
import * as service from "./voice-fill.service.js";
import { parseBody, sessionBody } from "./voice-fill.validation.js";

function actor(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export async function session(req: Request, res: Response) {
  res.json(await service.startSession(actor(req), sessionBody.parse(req.body ?? {})));
}

export async function parse(req: Request, res: Response) {
  res.json(await service.parse(actor(req), parseBody.parse(req.body)));
}
