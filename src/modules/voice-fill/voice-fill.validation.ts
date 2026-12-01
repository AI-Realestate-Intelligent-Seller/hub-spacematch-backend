import { z } from "zod";

export const sessionBody = z
  .object({
    languageCode: z.string().trim().regex(/^[a-z]{2,3}$/i, "Use a 2- or 3-letter language code.").optional(),
    // Names and local words the transcriber should expect (agents, suburbs, "HOA"…).
    keyterms: z.array(z.string().trim().min(1).max(50)).max(50, "At most 50 key terms.").optional(),
    vadSilenceSeconds: z.number().min(0.3).max(3).optional(),
  })
  .strict();
export type SessionInput = z.infer<typeof sessionBody>;

// The form's own choice lists, so the model can only return values the form accepts.
// Trimmed (not refused) to 40 values of 80 characters, as the old Convex version did.
const choices = z
  .array(z.string().max(200))
  .max(200)
  .transform(xs => [...new Set(xs.slice(0, 40).map(x => x.slice(0, 80)))]);

export const parseBody = z
  .object({
    mode: z.enum(["sale", "lease"]),
    kind: z.enum(["residential", "commercial"]),
    transcript: z.string().max(20_000, "That was too long. Say it in a shorter piece."),
    today: z.string().trim().min(1).max(60),
    options: z.record(z.string().max(40), choices).refine(o => Object.keys(o).length <= 20, "Too many choice lists."),
  })
  .strict();
export type ParseInput = z.infer<typeof parseBody>;
