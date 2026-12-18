import { hostInventoryAppSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

import { appBackupEventSchema } from "./appBackupEventSchema.ts";
import { APP_BACKUP_STATUSES } from "./appBackupViewSchema.ts";

/**
 * A stack environment's service backups, as its Bay machine last reported them
 * (#Q5486). Mirrors {@link appBackupViewSchema} for a stack's Compose services
 * that declare `x-lore.backup`.
 */
export const stackBackupViewSchema = z.object({
  status: z.enum(APP_BACKUP_STATUSES),
  host: z
    .object({
      id: z.uuid(),
      slug: z.string(),
      label: z.string().optional(),
      online: z.boolean(),
      deployAllowed: z.boolean(),
    })
    .optional(),
  reportedAt: z.string().optional(),
  /**
   * The stack environment's name (e.g. `production`, `next`).
   */
  env: z.string().optional(),
  services: z.array(
    z.object({
      service: z.string(),
      /**
       * The member's name on Bay (`<stack>.<service>`).
       */
      machineApp: z.string(),
      hookKind: z.enum(["postgres", "sqlite", "command"]).optional(),
      instance: hostInventoryAppSchema.optional(),
      events: z.array(appBackupEventSchema),
    }),
  ),
});

export type StackBackupView = Infer<typeof stackBackupViewSchema>;
