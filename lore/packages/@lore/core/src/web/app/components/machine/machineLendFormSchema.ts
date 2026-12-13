import { z } from "alepha";

/**
 * The Settings tab's lending field (#Q5091): the project to lend the
 * machine to, by id, as the select sends it.
 */
export const machineLendFormSchema = z.object({
  projectId: z.string().max(20),
});
