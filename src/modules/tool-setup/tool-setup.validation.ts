import { z } from "zod";

export const toggleToolBody = z.object({
  tool: z.string().trim().min(1, "Pick a tool.").max(60, "Tool name is too long."),
  done: z.boolean(),
});
