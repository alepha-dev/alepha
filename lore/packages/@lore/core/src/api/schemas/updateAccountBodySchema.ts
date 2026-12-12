import { type Infer, z } from "alepha";

/**
 * A change to an account's metadata (#E206): its name, its capabilities or
 * its non-secret config, each optional. Never its secret: a new secret goes
 * through the rotate endpoint, which no MCP tool reaches.
 */
export const updateAccountBodySchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  capabilities: z.array(z.string().min(1).max(32)).optional(),
  config: z.record(z.string(), z.any()).optional(),
});

export type UpdateAccountBody = Infer<typeof updateAccountBodySchema>;
