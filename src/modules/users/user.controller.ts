// HTTP only: validate input, call the service, send the result.
import type { Request, Response } from "express";
import type { AuthUser } from "../../types/auth.js";
import { unauthorized } from "../../utils/http-error.js";
import * as access from "./access-link.service.js";
import * as service from "./user.service.js";
import {
  acceptLinkBody,
  accessTokenParams,
  adminUpdateUserBody,
  invitationEmailParams,
  inviteBody,
  listUsersQuery,
  onboardingBody,
  updateMeBody,
  userIdParams,
} from "./user.validation.js";

function actor(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export async function getMe(req: Request, res: Response) {
  res.json(await service.getMe(actor(req)));
}

export async function updateMe(req: Request, res: Response) {
  res.json(await service.updateMe(actor(req), updateMeBody.parse(req.body)));
}

export async function getCmaHeadshot(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.json(await service.getCmaHeadshot(actor(req)));
}

export async function putCmaHeadshot(req: Request, res: Response) {
  res.json(await service.putCmaHeadshot(actor(req), req.body));
}

export async function listUsers(req: Request, res: Response) {
  res.json({ items: await service.listUsers(listUsersQuery.parse(req.query)) });
}

export async function adminUpdateUser(req: Request, res: Response) {
  const { id } = userIdParams.parse(req.params);
  res.json(await service.adminUpdateUser(actor(req), id, adminUpdateUserBody.parse(req.body)));
}

export async function listInvitations(_req: Request, res: Response) {
  res.json({ items: await service.listInvitations() });
}

export async function inviteUser(req: Request, res: Response) {
  res.status(201).json(await access.invite(actor(req), inviteBody.parse(req.body)));
}

export async function resendInvitation(req: Request, res: Response) {
  const { email } = invitationEmailParams.parse(req.params);
  res.json(await access.resendInvitation(actor(req), email));
}

export async function completeOnboarding(req: Request, res: Response) {
  res.json(await service.completeOnboarding(actor(req), onboardingBody.parse(req.body)));
}

export async function finishTour(req: Request, res: Response) {
  res.json(await service.finishTour(actor(req)));
}

/** Public: the /join/<token> page reads who the link is for. */
export async function checkAccessLink(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.json(await access.checkLink(accessTokenParams.parse(req.params).token));
}

/** Public: choose a password with the link. */
export async function acceptAccessLink(req: Request, res: Response) {
  const { token } = accessTokenParams.parse(req.params);
  res.json(await access.acceptLink(token, acceptLinkBody.parse(req.body).password));
}

export async function revokeInvitation(req: Request, res: Response) {
  const { email } = invitationEmailParams.parse(req.params);
  res.json(await service.revokeInvitation(email));
}

/** Public: the team roster (agent pickers, business cards, meet-your-agent pages). */
export async function roster(_req: Request, res: Response) {
  res.json({ items: await service.listRoster() });
}
