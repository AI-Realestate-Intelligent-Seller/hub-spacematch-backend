import { type Request, type Response, Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import type { AuthUser } from "../../types/auth.js";
import { unauthorized } from "../../utils/http-error.js";
import * as service from "./rental-inventory.service.js";
import { sourceBody, sourceIdParams } from "./rental-inventory.validation.js";

function actor(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
const idOf = (req: Request) => sourceIdParams.parse(req.params).id;

// /api/v1/rental-inventory (signed in)
export const rentalInventoryRoutes = Router();
rentalInventoryRoutes.use(requireAuth);
rentalInventoryRoutes.get("/", async (req: Request, res: Response) => void res.json(await service.list(actor(req)))); //              GET    /rental-inventory
rentalInventoryRoutes.post("/", async (req: Request, res: Response) => void res.status(201).json(await service.add(actor(req), sourceBody.parse(req.body)))); // POST /rental-inventory
rentalInventoryRoutes.post("/refresh", async (req: Request, res: Response) => void res.json(await service.refresh(actor(req)))); //  POST   /rental-inventory/refresh
rentalInventoryRoutes.put("/:id", async (req: Request, res: Response) => void res.json(await service.update(actor(req), idOf(req), sourceBody.parse(req.body)))); // PUT /rental-inventory/:id
rentalInventoryRoutes.delete("/:id", async (req: Request, res: Response) => void res.json(await service.remove(actor(req), idOf(req)))); // DELETE /rental-inventory/:id
rentalInventoryRoutes.post("/:id/check", async (req: Request, res: Response) => void res.json(await service.checkOne(actor(req), idOf(req)))); // POST /rental-inventory/:id/check
