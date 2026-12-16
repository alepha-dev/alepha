import { Button, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { useAction } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { machineAlertsFormSchema } from "./machineAlertsFormSchema.ts";
import { useMachine } from "./useMachine.ts";

export interface MachineAlertsSectionProps {
  machine: MachineDetail;
}

/**
 * A machine's resource alerts (#Q5289): the disk and memory use, in
 * percent, at which `machine.resource_high` is raised, once, until the
 * reading falls back under. An empty field turns its threshold off. A
 * section of the Settings tab since #Q5299.
 */
const MachineAlertsSection = (props: MachineAlertsSectionProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const { api, project, refetch } = useMachine();
  const [initialValues] = useState(() => ({
    disk: props.machine.alertDiskPercent,
    memory: props.machine.alertMemoryPercent,
  }));
  const form = useForm({
    id: `machine-alerts-${props.machine.id}`,
    schema: machineAlertsFormSchema,
    initialValues,
    handler: () => undefined,
  });
  const values = useFormValues(form);
  const percentOf = (value: unknown): number | null =>
    value === undefined || value === null || value === ""
      ? null
      : Number(value);
  const disk = percentOf(values.disk);
  const memory = percentOf(values.memory);
  const valid = [disk, memory].every(
    (it) => it === null || (Number.isInteger(it) && it >= 1 && it <= 100),
  );
  const unchanged =
    disk === (props.machine.alertDiskPercent ?? null) &&
    memory === (props.machine.alertMemoryPercent ?? null);
  const save = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        await api.updateMachine({
          params: { projectId: project.id, machine: props.machine.id },
          body: { alertDiskPercent: disk, alertMemoryPercent: memory },
        });
        await refetch();
        toaster.success(tr("machine.settings.alerts.saved"));
      },
    },
    [api, project, props.machine.id, disk, memory, refetch, toaster, tr],
  );
  const disabled = !props.machine.can.update || save.loading;
  return (
    <SettingsSection
      id="alerts"
      title={tr("machine.settings.alerts")}
      description={tr("machine.settings.alerts.description")}
    >
      <SettingsRow
        label={tr("machine.settings.alerts.disk")}
        htmlFor={form.input.disk.props.id}
      >
        <div className="w-24">
          <Control
            number
            input={form.input.disk}
            label=""
            disabled={disabled}
            inputProps={{ "data-testid": "machine-alerts-disk" }}
          />
        </div>
      </SettingsRow>
      <SettingsRow
        label={tr("machine.settings.alerts.memory")}
        htmlFor={form.input.memory.props.id}
      >
        <div className="w-24">
          <Control
            number
            input={form.input.memory}
            label=""
            disabled={disabled}
            inputProps={{ "data-testid": "machine-alerts-memory" }}
          />
        </div>
      </SettingsRow>
      {props.machine.can.update && (
        <SettingsRow label="">
          <Button
            type="button"
            loading={save.loading}
            disabled={unchanged || !valid}
            onClick={() => void save.run()}
            data-testid="machine-alerts-save"
          >
            {tr("machine.settings.save")}
          </Button>
        </SettingsRow>
      )}
    </SettingsSection>
  );
};

export default MachineAlertsSection;
