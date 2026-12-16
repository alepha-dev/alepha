import { Badge } from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { useI18n } from "alepha/react/i18n";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";

export interface MachineStatusSectionProps {
  machine: MachineDetail;
}

/**
 * Whether the machine runs the configuration Lore holds (#Q5299): the
 * revision Lore sent, applied when the machine acknowledged it, the
 * machine's own refusal when it sent one, else waiting for the machine.
 */
const MachineStatusSection = (props: MachineStatusSectionProps) => {
  const { tr } = useI18n<I18n, "en">();
  const revision = props.machine.configRevision;
  const acked = props.machine.configAckRevision ?? 0;
  const state = props.machine.configError
    ? "error"
    : revision === undefined || acked >= revision
      ? "applied"
      : "waiting";
  return (
    <SettingsSection id="status" title={tr("machine.settings.status")}>
      <SettingsRow
        label={tr("machine.settings.status.revision", {
          args: [String(revision ?? 0)],
        })}
        description={
          state === "error"
            ? props.machine.configError
            : state === "waiting"
              ? tr("machine.settings.status.waiting.description", {
                  args: [String(acked)],
                })
              : undefined
        }
      >
        <Badge
          data-testid="machine-config-status"
          data-state={state}
          variant={state === "applied" ? "secondary" : "outline"}
          className={
            state === "applied"
              ? "text-success-text"
              : state === "error"
                ? "text-danger-text border-danger/40"
                : undefined
          }
        >
          {state === "applied"
            ? tr("machine.settings.status.applied")
            : state === "error"
              ? tr("machine.settings.status.error")
              : tr("machine.settings.status.waiting")}
        </Badge>
      </SettingsRow>
    </SettingsSection>
  );
};

export default MachineStatusSection;
