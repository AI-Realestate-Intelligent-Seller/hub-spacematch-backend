// HTTP only: validate input, call the service, send the result.
import type { Request, Response } from "express";
import type { AuthUser } from "../../types/auth.js";
import { unauthorized } from "../../utils/http-error.js";
import * as service from "./tool-setup.service.js";
import { toggleToolBody } from "./tool-setup.validation.js";

function actor(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export async function mine(req: Request, res: Response) {
  res.json(await service.mine(actor(req)));
}

export async function toggle(req: Request, res: Response) {
  const { tool, done } = toggleToolBody.parse(req.body);
  res.json(await service.toggle(actor(req), tool, done));
}
