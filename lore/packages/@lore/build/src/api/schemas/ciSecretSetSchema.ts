import { type Infer, z } from "alepha";

/**
 * Payload to create or rotate a project CI secret (#E231, #Q5506).
 */
export const ciSecretSetSchema = z.object({
  value: z.string().min(1).max(65_536),
  protectedOnly: z.boolean().optional(),
});

export type CiSecretSet = Infer<typeof ciSecretSetSchema>;
