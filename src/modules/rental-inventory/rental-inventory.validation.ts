import { z } from "zod";
import { idParam } from "../../utils/fields.js";

const text = (max: number, empty: string, tooLong: string) =>
  z.string({ error: empty }).transform(v => v.trim().replace(/\s+/g, " ")).pipe(z.string().min(1, empty).max(max, tooLong));

export const sourceBody = z.object({
  name: text(100, "Enter a building name.", "Building name is too long (100 characters max)."),
  neighborhood: text(80, "Enter a neighborhood.", "Neighborhood is too long (80 characters max)."),
  website: z.string({ error: "Enter the building's website." }).max(700, "That web address is too long."),
});
export type SourceInput = z.infer<typeof sourceBody>;

export const sourceIdParams = idParam;
