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
      })
      .loose()
      .prefault({}),
    apps: z.record(z.string(), z.object({}).loose()).default({}),
    stacks: z.record(z.string(), z.object({}).loose()).default({}),
    ingress: z.object({}).loose().default({}),
    runners: z.object({}).loose().default({}),
  })
  .loose();

export type BayState = Infer<typeof stateSchema>;
