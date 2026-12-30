import { useI18n } from "alepha/react/i18n";

import type { StackHealth } from "./stackHealth.ts";
import type { StackServiceRow } from "./stackServiceRow.ts";

/**
 * How a service is doing: its dot, and the words beside it. The words of a
 * reported service are the machine's own (`running`, `exited`).
 */
export const useStackServiceState = (deployed: boolean) => {
  const { tr } = useI18n();
  return (row: StackServiceRow): { health: StackHealth; label: string } => {
    if (!row.service) {
      return { health: "none", label: tr("stacks.services.undeclared") };
    }
    if (!deployed) {
      return { health: "none", label: tr("stacks.services.notDeployed") };
    }
    if (row.service.state === undefined) {
      return { health: "none", label: tr("stacks.services.unreported") };
    }
    return {
      health:
        row.service.running && row.service.state !== "degraded"
          ? "running"
          : "degraded",
      label: row.service.state,
    };
  };
};
