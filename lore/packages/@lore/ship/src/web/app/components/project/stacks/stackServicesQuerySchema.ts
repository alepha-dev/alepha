import { type Infer, z } from "alepha";

/**
 * What the Services tab keeps in its address: the open service, and the
 * section of its panel when it is not the first.
 */
export const stackServicesQuerySchema = z.object({
  service: z.string().optional(),
  section: z.enum(["details", "logs", "backups"]).optional(),
});

export type StackServicesQuery = Infer<typeof stackServicesQuerySchema>;
export type StackServiceSection = NonNullable<StackServicesQuery["section"]>;
