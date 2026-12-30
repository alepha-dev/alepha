/**
 * How the services of an environment are doing, taken together:
 *
 * - `running`: all of them run;
 * - `degraded`: at least one does not;
 * - `none`: its machine has not reported it, so nobody knows.
 */
export type StackHealth = "running" | "degraded" | "none";

export const stackHealth = (
  services: Array<{ running: boolean }> | undefined,
): StackHealth => {
  if (!services || services.length === 0) return "none";
  return services.every((it) => it.running) ? "running" : "degraded";
};
