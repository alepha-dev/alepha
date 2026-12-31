import { type Infer, z } from "alepha";

/**
 * How much of a project's unnamed work a machine takes there (#E274), one
 * value per machine and per project: `auto` takes any run that names no
 * machine, `spare` the same runs only when no fitting `auto` machine has a
 * free slot, `named` only the runs that name it.
 */
export const MACHINE_NEW_RUNS = ["auto", "spare", "named"] as const;

export const machineNewRunsSchema = z.enum(MACHINE_NEW_RUNS);

export type MachineNewRuns = Infer<typeof machineNewRunsSchema>;
