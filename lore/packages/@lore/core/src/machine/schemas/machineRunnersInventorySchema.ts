import { type Infer, z } from "alepha";

/**
 * The runners part of a machine's inventory, as Bay reports it (#Q5300):
 * who jobs run as, the lanes' widths, the memory cap, the job-run commands
 * running, and what the jobs user has on its PATH. Bay builds it in
 * `Runners.inventoryPart`; Lore reads it on the machine console's Runners
 * tab, parsed once in `useMachine`.
 *
 * Loose and forgiving on purpose: an older or newer Bay sends a field more
 * or less, and the tab shows what it can rather than nothing. A part that
 * says only `error` is a machine whose jobs user could not be resolved.
 */
export const machineToolQuotaSchema = z
  .object({
    label: z.string(),
    group: z.string().optional(),
    usedPercent: z.number(),
    resetsAt: z.string().optional(),
  })
  .loose();

export const machineToolSchema = z
  .object({
    name: z.string(),
    /** `agent` for an agent CLI Bay has an adapter for, `tool` otherwise. */
    kind: z.string().optional(),
    found: z.boolean().optional(),
    version: z.string().optional(),
    error: z.string().optional(),
    signedIn: z.boolean().optional(),
    account: z.string().optional(),
    quota: z.array(machineToolQuotaSchema).optional(),
    models: z
      .array(z.object({ id: z.string(), label: z.string().optional() }).loose())
      .optional(),
  })
  .loose();

export const machineRunnersInventorySchema = z
  .object({
    user: z.string().optional(),
    /** Jobs run as the user Bay itself runs as, not a user of their own. */
    asSelf: z.boolean().optional(),
    /** The PATH jobs see, `runners:path`, host-local. */
    path: z.string().optional(),
    /** The job-run commands running, by id. */
    running: z.array(z.string()).optional(),
    /** Each lane's width: `runners:concurrency`. */
    lanes: z
      .object({
        write: z.number().optional(),
        read: z.number().optional(),
        chat: z.number().optional(),
      })
      .loose()
      .optional(),
    /**
     * How long a kept `job-*` or `chat-*` worktree stays before Bay deletes
     * it, as `runners:workspaceTtl` writes it (`7d`; `0d` is never). A Bay
     * before #Q6478 does not say.
     */
    workspaceTtl: z.string().optional(),
    /**
     * Whether its Bay takes an exclusive CI job (#Q6816). An older one does
     * not say, and refuses the job.
     */
    exclusive: z.boolean().optional(),
    /**
     * Whether the machine has Docker, which a CI job's `services` need, and
     * whether its jobs can use it. A Bay before #Q6725 does not say.
     */
    docker: z
      .object({
        installed: z.boolean().optional(),
        jobs: z.boolean().optional(),
      })
      .loose()
      .optional(),
    memory: z
      .object({ memoryMax: z.number().optional(), off: z.string().optional() })
      .loose()
      .optional(),
    tools: z.array(machineToolSchema).optional(),
    error: z.string().optional(),
  })
  .loose();

export type MachineTool = Infer<typeof machineToolSchema>;
export type MachineRunnersInventory = Infer<
  typeof machineRunnersInventorySchema
>;
