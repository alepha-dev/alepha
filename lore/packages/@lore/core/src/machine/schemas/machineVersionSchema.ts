import { type Infer, z } from "alepha";

/**
 * A Bay version as an upgrade names it: a release, `x.y.z`, or a build of the
 * `latest` channel, `x.y.z-latest.<n>` (#Q6578), and nothing else.
 *
 * No range, no tag, no other prerelease, no URL: an upgrade names the exact
 * version to install from the registry, and the machine decides where to get
 * it.
 */
export const MACHINE_UPGRADE_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-latest\.([1-9]\d*))?$/;

export const machineVersionSchema = z
  .string()
  .max(32)
  .regex(MACHINE_UPGRADE_VERSION, "a version is x.y.z or x.y.z-latest.<n>");

export type MachineVersion = Infer<typeof machineVersionSchema>;

/**
 * The Bay version a machine says it runs, at enrolment and in its hello:
 * `x.y.z`, or a semver one with a prerelease or build suffix
 * (`1.2.3-q5218`, `1.2.2-e209`), as a Bay installed by hand from a branch
 * reports (#Q5265).
 *
 * It describes what already runs, so refusing it only left such a machine
 * half-linked. Lore records it as given, and `BayUpgrade` compares it with
 * what an upgrade may install. Capped at the stored column's 32.
 */
export const machineRunningVersionSchema = z
  .string()
  .max(32)
  .regex(
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
    "a version is x.y.z, with an optional -prerelease or +build suffix",
  );
