// /api/v1/notifications (signed in): phone / browser notifications.
//   GET    /notifications/me              → { configured, vapidKey, categories[{id,label,description,on}], devices[] }
//   PATCH  /notifications/me              { category, on }   turn one kind on/off
//   POST   /notifications/devices         { endpoint, p256dh, auth, device? }   this device turned on
//   DELETE /notifications/devices         { endpoint } | { id }   turn a device off (also on sign-out)
//   POST   /notifications/test            a test to all my devices
//   GET    /notifications/overview        staff: who has notifications on
//   POST   /notifications/remind          staff: { email }   email someone who has them off, with a link to turn them on
//   POST   /notifications/send            staff: { to: "everyone" | "role:agent" | email, title, body, url? }
import { Router } from "express";
import { z } from "zod";
import { requireAuth, requirePermission } from "../../middlewares/auth.js";
import * as service from "./notification.service.js";

export const notificationRoutes = Router();
notificationRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

const device = z.object({
  endpoint: z.url("Invalid subscription.").max(1000),
  p256dh: z.string().min(1).max(200),
  auth: z.string().min(1).max(100),
  device: z.string().max(80).optional(),
});

notificationRoutes.get("/me", async (req, res) => { res.json(await service.mine(req.user!)); });
notificationRoutes.patch("/me", async (req, res) => {
  const b = z.object({ category: z.string().max(40), on: z.boolean() }).parse(req.body);
  res.json(await service.setCategory(req.user!, b.category, b.on));
});
notificationRoutes.post("/devices", async (req, res) => { res.json(await service.addDevice(req.user!, device.parse(req.body))); });
notificationRoutes.delete("/devices", async (req, res) => {
  const b = z.object({ endpoint: z.string().min(1).max(1000).optional(), id: z.string().max(64).optional() }).parse(req.body ?? {});
  res.json(await service.removeDevice(req.user!, b));
});
notificationRoutes.post("/test", async (req, res) => { res.json(await service.sendTest(req.user!)); });
notificationRoutes.get("/overview", requirePermission("notifications.manage"), async (req, res) => { res.json(await service.overview(req.user!)); });
notificationRoutes.post("/remind", requirePermission("notifications.manage"), async (req, res) => {
  const { email } = z.object({ email: z.email().max(200) }).parse(req.body);
  res.json(await service.remind(req.user!, email));
});
notificationRoutes.post("/send", requirePermission("notifications.manage"), async (req, res) => {
  const b = z
    .object({
      to: z.union([z.literal("everyone"), z.enum(["role:admin", "role:ops", "role:agent"]), z.email().max(200)]),
      title: z.string().trim().min(1, "Add a title.").max(90),
      body: z.string().trim().min(1, "Add a message.").max(180),
      url: z.string().trim().max(300).regex(/^\/(?!\/)/, "Use a Hub page like /listings").optional().or(z.literal("")),
    })
    .parse(req.body);
  res.json(await service.send(req.user!, b));
});
