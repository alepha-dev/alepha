import { type Infer, z } from "alepha";

/**
 * A Bay version as the wire carries it: `x.y.z` and nothing else.
 *
 * No range, no tag, no prerelease, no URL: an upgrade names the exact version
 * to install from the registry, and the machine decides where to get it.
 */
export const machineVersionSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+$/, "a version is x.y.z");

export type MachineVersion = Infer<typeof machineVersionSchema>;
