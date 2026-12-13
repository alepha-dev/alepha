import { z } from "alepha";

/**
 * The Ingress tab's form (#Q5091): `machineIngressBodySchema` as fields
 * a person types, every optional one a string the tab reads back.
 */
export const machineIngressFormSchema = z.object({
  mode: z.enum(["cloudflare", "caddy", "none"]),
  accountId: z.string().optional(),
  tunnelToken: z.string().optional(),
  replicas: z.string().optional(),
  acmeEmail: z.string().optional(),
  httpPort: z.string().optional(),
  httpsPort: z.string().optional(),
});
