import { $atom, type Infer, z } from "alepha";

const activeMachineUpgradeSchema = z.object({
  projectId: z.integer(),
  slug: z.string(),
  fromVersion: z.string().optional(),
  targetVersion: z.string().optional(),
  commandId: z.string().optional(),
  startedAt: z.number(),
});

const pendingMachineUpgradeSchema = z.object({
  projectId: z.integer(),
  slug: z.string(),
  fromVersion: z.string().optional(),
  targetVersion: z.string(),
  pendingAt: z.string().optional(),
  startedAt: z.number(),
  timedOut: z.boolean().optional(),
});

export type ActiveMachineUpgrade = Infer<typeof activeMachineUpgradeSchema>;
export type PendingMachineUpgrade = Infer<typeof pendingMachineUpgradeSchema>;

/**
 * Machines currently executing or waiting on a Bay upgrade in this session
 * (#Q5724), shared between Settings > Machines and every tab of the Machine
 * console so navigating between views or refetching from a child tab keeps the
 * inline indicator and bounded live refresh in sync until Bay settles.
 */
export const machineUpgradesAtom = $atom({
  name: "lore.machine.upgrades",
  schema: z.object({
    active: z.record(z.string(), activeMachineUpgradeSchema),
    pending: z.record(z.string(), pendingMachineUpgradeSchema),
    cancelledPending: z.record(z.string(), z.boolean()),
  }),
  default: {
    active: {},
    pending: {},
    cancelledPending: {},
  },
});
