import { type Infer, z } from "alepha";

/**
 * An account's new secret (#E206), written once and never read back. The
 * web and the CLI only: no MCP tool rotates.
 */
export const rotateAccountBodySchema = z.object({
  secret: z.string().trim().min(1).max(4096),
});

export type RotateAccountBody = Infer<typeof rotateAccountBodySchema>;
