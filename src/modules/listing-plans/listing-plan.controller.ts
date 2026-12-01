// HTTP only: validate input, call the service, send the result.
import type { Request, Response } from "express";
import type { AuthUser } from "../../types/auth.js";
import { unauthorized } from "../../utils/http-error.js";
import * as v from "../listings/listing.validation.js";
import * as service from "./listing-plan.service.js";
import { requestPlanBody } from "./listing-plan.validation.js";

function actor(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export async function get(req: Request, res: Response) {
  const { id } = v.idParams.parse(req.params);
  res.json(await service.forListing(actor(req), id));
}

export async function request(req: Request, res: Response) {
  const { id } = v.idParams.parse(req.params);
  res.status(202).json(await service.request(actor(req), id, requestPlanBody.parse(req.body ?? {})));
}
