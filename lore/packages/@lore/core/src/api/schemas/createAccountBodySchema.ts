import { type Infer, z } from "alepha";

/**
 * A new account (#E206): its name, its provider, the capabilities it is
 * for (all of the provider's when omitted), the provider's non-secret
 * config, and the secret, written once and never read back. A provider that
 * holds no secret takes none.
 *
 * ⚠️ Taken by the web and the CLI only: no MCP tool creates an account, since
 * a tool's arguments pass through a model's context.
 */
export const createAccountBodySchema = z.object({
  name: z.string().trim().min(1).max(64),
  provider: z.string().trim().min(1).max(32),
  capabilities: z.array(z.string().min(1).max(32)).optional(),
  config: z.record(z.string(), z.any()).optional(),
  secret: z.string().trim().min(1).max(4096).optional(),
});

export type CreateAccountBody = Infer<typeof createAccountBodySchema>;
