import { Button, Card, CardContent, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { useAction } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { machineAlertsFormSchema } from "./machineAlertsFormSchema.ts";
import { useMachine } from "./useMachine.ts";

export interface MachineAlertsCardProps {
  machine: MachineDetail;
}

/**
 * A machine's resource alerts (#Q5289): the disk and memory use, in
 * percent, at which `machine.resource_high` is raised, once, until the
 * reading falls back under. An empty field turns its threshold off.
 */
const MachineAlertsCard = (props: MachineAlertsCardProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const { api, project, refetch } = useMachine();
  const [initialValues] = useState(() => ({
    disk: props.machine.alertDiskPercent,
    memory: props.machine.alertMemoryPercent,
  }));
  const form = useForm({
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
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold">
            {tr("machine.settings.alerts")}
          </h3>
          <p className="text-muted-foreground text-xs">
            {tr("machine.settings.alerts.description")}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Control
            number
            input={form.input.disk}
            label={tr("machine.settings.alerts.disk")}
            disabled={disabled}
          />
          <Control
            number
            input={form.input.memory}
            label={tr("machine.settings.alerts.memory")}
            disabled={disabled}
          />
        </div>
        {props.machine.can.update && (
          <div>
            <Button
              type="button"
              loading={save.loading}
              disabled={unchanged || !valid}
              onClick={() => void save.run()}
              data-testid="machine-alerts-save"
            >
              {tr("machine.settings.save")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default MachineAlertsCard;
