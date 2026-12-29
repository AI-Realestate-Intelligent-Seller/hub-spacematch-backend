// HTTP only: validate input, call the service, send the result.
import type { Request, Response } from "express";
import type { AuthUser } from "../../types/auth.js";
import { unauthorized } from "../../utils/http-error.js";
import * as service from "./seller-list.service.js";
import * as v from "./seller-list.validation.js";

function actor(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
const id = (req: Request) => v.idParams.parse(req.params).id;

export async function config(req: Request, res: Response) {
  res.json(await service.getConfig(actor(req), v.asQuery.parse(req.query).as));
}
export async function checkZip(req: Request, res: Response) {
  actor(req);
  res.json(await service.checkZip(v.zipParams.parse(req.params).zip));
}
export async function place(req: Request, res: Response) {
  res.status(201).json(await service.place(actor(req), v.placeBody.parse(req.body ?? {})));
}
export async function mine(req: Request, res: Response) {
  res.json(await service.mine(actor(req), v.asQuery.parse(req.query).as));
}
export async function cancel(req: Request, res: Response) {
  res.json(await service.cancel(actor(req), id(req)));
}
export async function markSent(req: Request, res: Response) {
  res.json(await service.markSent(actor(req), id(req)));
}
export async function queue(req: Request, res: Response) {
  res.json(await service.queue(actor(req)));
}
export async function confirmPayment(req: Request, res: Response) {
  const b = v.paymentBody.parse(req.body ?? {});
  res.json(await service.confirmPayment(actor(req), id(req), b.received, b.note));
}
export async function waive(req: Request, res: Response) {
  res.json(await service.waive(actor(req), id(req)));
}
export async function adminCancel(req: Request, res: Response) {
  res.json(await service.adminCancel(actor(req), id(req), v.noteBody.parse(req.body ?? {}).note));
}
export async function retry(req: Request, res: Response) {
  res.json(await service.retry(actor(req), id(req)));
}
export async function mail(req: Request, res: Response) {
  res.json(await service.mailFor(actor(req), id(req)));
}
export async function stopSeries(req: Request, res: Response) {
  res.json(await service.stopSeries(actor(req), id(req)));
}
export async function cancelMailing(req: Request, res: Response) {
  res.json(await service.cancelMailing(actor(req), id(req)));
}
export async function mailNow(req: Request, res: Response) {
  res.json(await service.mailNow(actor(req), id(req)));
}
export async function retryDrop(req: Request, res: Response) {
  res.json(await service.retryDrop(actor(req), id(req)));
}
export async function lobMonth(req: Request, res: Response) {
  res.json(await service.lobMonth(actor(req)));
}
export async function getCopyAddress(req: Request, res: Response) {
  res.json(await service.getCopyAddress(actor(req), v.asQuery.parse(req.query).as));
}
export async function saveCopyAddress(req: Request, res: Response) {
  res.json(await service.saveCopyAddress(actor(req), v.copyAddressBody.parse(req.body ?? {})));
}

export async function mailerCsv(req: Request, res: Response) {
  res.json(await service.mailerCsv(actor(req), id(req)));
}
