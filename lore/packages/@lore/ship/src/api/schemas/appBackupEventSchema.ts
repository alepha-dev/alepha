import { type Infer, z } from "alepha";

/**
 * One thing a machine reported happening to a copy's backups: a backup
 * taken, verified or restored, read from the machine's events (#Q5104).
 */
export const appBackupEventSchema = z.object({
  id: z.uuid(),
  kind: z.string().max(64),
  app: z.string().max(100).optional(),
  env: z.string().max(100).optional(),
  /**
   * When it happened, on the machine's clock.
   */
  at: z.string().max(40),
  data: z.record(z.string(), z.any()).optional(),
});

export type AppBackupEvent = Infer<typeof appBackupEventSchema>;
