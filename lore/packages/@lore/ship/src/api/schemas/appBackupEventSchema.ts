import { type Infer, z } from "alepha";

/**
 * One thing a machine reported happening to a copy's backups: a backup
 * taken, verified or restored. Machines report none yet, so the Backups tab
 * reads its commands' results; the shape stays for when they do (#Q4968
 * dropped the Go Bay's `host_events` it used to come from).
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
