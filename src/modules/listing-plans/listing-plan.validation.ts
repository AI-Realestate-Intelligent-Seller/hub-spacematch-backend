import { z } from "zod";

const optionalTrimmed = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} is too long (${max} characters at most).`)
    .optional()
    .transform(v => (v ? v : undefined));

export const requestPlanBody = z.object({
  neighborhood: optionalTrimmed(120, "Neighborhood"),
  notes: optionalTrimmed(1500, "Notes"),
});
