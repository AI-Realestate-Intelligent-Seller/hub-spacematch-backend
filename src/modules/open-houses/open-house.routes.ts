import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as c from "./open-house.controller.js";

// /api/v1/open-houses (signed in)
export const openHouseRoutes = Router();
openHouseRoutes.use(requireAuth);
openHouseRoutes.get("/", c.list); //             GET    /open-houses (today on)
openHouseRoutes.post("/", c.create); //          POST   /open-houses
openHouseRoutes.put("/:id/host", c.claim); //    PUT    /open-houses/:id/host  { claim }
openHouseRoutes.get("/:id/signin", c.board); //   GET    /open-houses/:id/signin (live guest list)
openHouseRoutes.post("/:id/signin", c.startSignin); // POST /open-houses/:id/signin (makes the QR key)
openHouseRoutes.delete("/:id", c.remove); //     DELETE /open-houses/:id
