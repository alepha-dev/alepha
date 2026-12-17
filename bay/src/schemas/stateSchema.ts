import { type Infer, z } from "alepha";

/**
 * `state.json`: what this machine is, as opposed to what it is meant to do.
 * Written by the daemon only; `bay get` never edits it.
 */
export const stateSchema = z
  .object({
    /** This machine's id in Lore, a UUID given at enrolment. */
    machineId: z.uuid().optional(),
    version: z.string().optional(),
    startedAt: z.string().optional(),
    lore: z
      .object({
        connected: z.boolean().default(false),
        lastConnectedAt: z.string().optional(),
        lastConfigSyncAt: z.string().optional(),
        /** The revision of Lore's config this machine last applied. */
        configRevision: z.integer().min(0).default(0),
        /**
         * That config as applied, secrets as digests: what a later push is
         * compared with, to tell a key set here from one Lore changed.
         */
        config: z.record(z.string(), z.any()).optional(),
      })
      .loose()
      .prefault({}),
    /**
     * The upgrade under way, written before the handoff starts: the Bay that
     * comes up at `to` acknowledges Lore's command, one that comes up at
     * any other version reports the upgrade failed.
     */
    upgrade: z
      .object({
        from: z.string(),
        to: z.string(),
        at: z.string(),
        commandId: z.string().optional(),
      })
      .optional(),
    /**
     * A restart Lore asked for (#Q5284), written before the supervisor is
     * told: the Bay that comes up in another process acknowledges Lore's
     * command.
     */
    restart: z
      .object({
        commandId: z.string(),
        at: z.string(),
        pid: z.number(),
      })
      .optional(),
    metrics: z
      .object({
        /** The last state seen of each watched unit, by name. */
        units: z.record(z.string(), z.string()).default({}),
        /** When the last inventory was sent. */
        inventoryAt: z.string().optional(),
      })
      .loose()
      .prefault({}),
    apps: z.record(z.string(), z.object({}).loose()).default({}),
    /** Runtime image tag to the digest `bay runtimes pull` last resolved. */
    runtimes: z
      .object({ locks: z.record(z.string(), z.string()).default({}) })
      .loose()
      .prefault({}),
    stacks: z.record(z.string(), z.object({}).loose()).default({}),
    ingress: z.object({}).loose().default({}),
    runners: z.object({}).loose().default({}),
    hostBackup: z
      .object({
        last: z
          .object({
            at: z.string(),
            key: z.string(),
            trigger: z.string(),
            bytes: z.number(),
            storedBytes: z.number(),
            files: z.number(),
          })
          .optional(),
        failure: z
          .object({
            at: z.string(),
            error: z.string(),
            consecutive: z.number(),
          })
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

export type BayState = Infer<typeof stateSchema>;
