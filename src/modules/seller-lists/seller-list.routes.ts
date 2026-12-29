import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as c from "./seller-list.controller.js";

// /api/v1/seller-lists (signed in): "Mail the neighbors" owner lists.
export const sellerListRoutes = Router();
sellerListRoutes.use(requireAuth);
sellerListRoutes.get("/config", c.config); //              GET  ?as=agent@  prices, first-free, unpaid, agents (staff)
sellerListRoutes.get("/zip/:zip", c.checkZip); //          GET  can we build a list for this ZIP?
sellerListRoutes.get("/mine", c.mine); //                  GET  ?as=agent@  my orders
sellerListRoutes.get("/orders", c.queue); //               GET  staff: every order + totals
sellerListRoutes.get("/lob-month", c.lobMonth); //         GET  staff: live Lob cards this month
sellerListRoutes.get("/copy-address", c.getCopyAddress); // GET  ?as=  where the agent's own copy goes
sellerListRoutes.put("/copy-address", c.saveCopyAddress); // PUT  { agentEmail?, line1, line2?, city, state, zip }
sellerListRoutes.post("/", c.place); //                    POST order a list
sellerListRoutes.post("/:id/cancel", c.cancel); //         POST while still in line
sellerListRoutes.post("/:id/sent", c.markSent); //         POST "I sent it" (Zelle)
sellerListRoutes.post("/:id/payment", c.confirmPayment); // POST { received, note? } payment confirmers
sellerListRoutes.post("/:id/waive", c.waive); //           POST payment confirmers
sellerListRoutes.post("/:id/admin-cancel", c.adminCancel); // POST staff
sellerListRoutes.post("/:id/retry", c.retry); //           POST staff, failed lists
sellerListRoutes.get("/:id/mailer-csv", c.mailerCsv);
sellerListRoutes.get("/:id/mail", c.mail); //              GET  "Mail it for me": drops, cards, proofs
sellerListRoutes.post("/:id/stop-series", c.stopSeries); // POST
sellerListRoutes.post("/:id/cancel-mailing", c.cancelMailing); // POST before paying for card 1
sellerListRoutes.post("/:id/mail-now", c.mailNow); //      POST the agent, from their own Lob account
sellerListRoutes.post("/:id/retry-drop", c.retryDrop); //  POST payment confirmers, or the agent on their own Lob account
