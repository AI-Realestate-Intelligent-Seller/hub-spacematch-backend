import { z } from "zod";

const email = z.string().trim().toLowerCase().email().max(200);

export const asQuery = z.object({ as: email.optional() });

export const placeBody = z
  .object({
    zips: z.array(z.string().trim().max(10)).max(10).default([]),
    // Building order: street addresses (each with its ZIP) instead of whole ZIPs.
    buildings: z.array(z.object({ address: z.string().max(200), zip: z.string().max(10) })).max(20).optional(),
    years: z.union([z.literal(0), z.literal(5), z.literal(7), z.literal(10), z.literal(15), z.literal(20)]),
    types: z.enum(["half", "both", "sfr", "condo"]),
    top: z.union([z.literal(0), z.literal(200), z.literal(400), z.literal(800)]),
    skipTrusts: z.boolean(),
    as: email.optional(),
    // "Mail it for me": we also build, proof and mail the cards (once, or a 3-card series). Omitted = just the list.
    mail: z.enum(["once", "series"]).optional(),
  })
  .strict();
export type PlaceInput = z.infer<typeof placeBody>;

export const idParams = z.object({ id: z.string().trim().min(1).max(64) });
export const zipParams = z.object({ zip: z.string().trim().regex(/^\d{5}$/, "Use a 5-digit ZIP code.") });
export const paymentBody = z.object({ received: z.boolean(), note: z.string().max(500).optional() }).strict();
export const copyAddressBody = z
  .object({
    agentEmail: email.optional(),
    line1: z.string().trim().max(64),
    line2: z.string().trim().max(64).optional(),
    city: z.string().trim().max(40),
    state: z.string().trim().max(2),
    zip: z.string().trim().max(10),
  })
  .strict();
export const noteBody = z.object({ note: z.string().max(500).optional() }).strict();
