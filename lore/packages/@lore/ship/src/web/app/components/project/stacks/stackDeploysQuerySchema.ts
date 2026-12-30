import { z } from "alepha";

/**
 * What the Deploys tab keeps in its address: the open row, a deploy by its
 * id, or a revision no listed deploy holds by its number.
 */
export const stackDeploysQuerySchema = z.object({
  deploy: z.string().optional(),
  revision: z.string().optional(),
});
