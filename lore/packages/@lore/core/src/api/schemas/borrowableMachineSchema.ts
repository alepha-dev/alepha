import { type Infer, z } from "alepha";

/**
 * A machine owned by another project that the caller may borrow into a target
 * project (#Q5656): includes home project identity, online state, platform,
 * modules, version, and hardware capacity so the picker can display rich
 * details without extra round trips.
 */
export const borrowableMachineSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  label: z.string().optional(),
  homeProjectId: z.integer(),
  homeProjectSlug: z.string(),
  homeProjectTitle: z.string(),
  online: z.boolean(),
  enrolled: z.boolean(),
  version: z.string().optional(),
  platform: z.string().optional(),
  arch: z.string().optional(),
  modules: z.array(z.string()),
  hardware: z
    .object({
      cpus: z.integer().optional(),
      cpuModel: z.string().optional(),
      memoryTotal: z.number().optional(),
    })
    .optional(),
});

export type BorrowableMachine = Infer<typeof borrowableMachineSchema>;
