import type { StackBackupView } from "../../../../../api/schemas/stackBackupViewSchema.ts";
import type { StackServicesResource } from "../../../../../api/schemas/stackServicesResourceSchema.ts";

export type StackService = StackServicesResource["services"][number];

/**
 * One line of the Services tab. `service` is absent for one the machine still
 * holds backups of and the compose file no longer declares.
 */
export interface StackServiceRow {
  name: string;
  service?: StackService;
  backup?: StackBackupView["services"][number];
  /** Volumes the service mounts that no backup hook covers. */
  uncovered: string[];
}

export const stackServiceRows = (
  data: StackServicesResource | undefined,
  backups: StackBackupView | undefined,
): StackServiceRow[] => {
  const services = data?.services ?? [];
  const kept = backups?.services ?? [];
  const uncovered = new Set(
    (data?.volumes ?? [])
      .filter((it) => it.backedUp === false)
      .map((it) => it.name),
  );
  const declared = new Set(services.map((it) => it.name));
  return [
    ...services.map((service) => ({
      name: service.name,
      service,
      backup: kept.find((it) => it.service === service.name),
      uncovered: (service.mounts ?? [])
        .map((it) => it.volume)
        .filter((it) => uncovered.has(it)),
    })),
    ...kept
      .filter((it) => !declared.has(it.service))
      .map((backup) => ({ name: backup.service, backup, uncovered: [] })),
  ];
};

/** When the service was last dumped, if ever. */
export const stackLastBackupAt = (row: StackServiceRow) =>
  row.backup?.instance?.backup?.last?.at ?? row.backup?.instance?.lastBackupAt;
