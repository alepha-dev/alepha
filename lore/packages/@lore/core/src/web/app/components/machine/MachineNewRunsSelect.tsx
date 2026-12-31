import { Control } from "@alepha/ui/form";
import { useClient } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Hand, Shuffle, Umbrella } from "lucide-react";

import type { ProjectMachineController } from "../../../../api/controllers/ProjectMachineController.ts";
import type { MachineNewRuns } from "../../../../api/schemas/machineNewRunsSchema.ts";
import { machineNewRunsFormSchema } from "./machineNewRunsFormSchema.ts";

export interface MachineNewRunsSelectProps {
  projectId: number;
  machine: { id: string; slug: string; newRuns: MachineNewRuns };
  /**
   * The reader holds `machine:update` in the project: without it the value
   * is read, with no menu.
   */
  canEdit: boolean;
  /**
   * Told once the server took the new value.
   */
  onChanged?: () => void | Promise<void>;
}

/**
 * Which runs that name no machine a machine takes in the project (#Q6754,
 * #E274): Auto any of them, Spare when the Auto machines are full, By name
 * only the runs that pick it. A compact select on the Machines list and in
 * the machine's General section, saved as it is picked.
 */
const MachineNewRunsSelect = (props: MachineNewRunsSelectProps) => {
  const { tr } = useI18n();
  const api = useClient<ProjectMachineController>();
  const form = useForm({
    id: `machine-new-runs-${props.machine.id}`,
    schema: machineNewRunsFormSchema,
    initialValues: { newRuns: props.machine.newRuns },
    keepDirty: false,
    submitOnChange: true,
    handler: async (values) => {
      await api.setMachineNewRuns({
        params: { projectId: props.projectId, machine: props.machine.id },
        body: { newRuns: values.newRuns },
      });
      await props.onChanged?.();
    },
  });
  const { loading } = useFormState(form, ["loading"]);
  const icons = { auto: Shuffle, spare: Umbrella, named: Hand } as const;
  const items = (["auto", "spare", "named"] as const).map((value) => {
    const Icon = icons[value];
    return {
      value,
      label: tr(`machines.newRuns.${value}`),
      hint: tr(`machines.newRuns.${value}.hint`),
      icon: <Icon className="size-3.5" />,
    };
  });

  if (!props.canEdit) {
    const Icon = icons[props.machine.newRuns];
    return (
      <span
        className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap"
        data-testid="machine-new-runs"
        data-value={props.machine.newRuns}
      >
        <Icon className="text-muted-foreground size-3.5" aria-hidden />
        {tr(`machines.newRuns.${props.machine.newRuns}`)}
      </span>
    );
  }
  return (
    // A click or a key in the select, or in its menu (a portal, whose events
    // still bubble through React), is not one on the row.
    <span
      className="inline-flex"
      role="presentation"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      data-testid="machine-new-runs"
      data-value={props.machine.newRuns}
    >
      <Control
        input={form.input.newRuns}
        label=""
        icon={null}
        size="xs"
        triggerClassName="w-28"
        popupClassName="min-w-60"
        disabled={loading}
        inputProps={{
          "aria-label": tr("machines.newRuns.label", {
            args: [props.machine.slug],
          }),
        }}
        items={items}
      />
    </span>
  );
};

export default MachineNewRunsSelect;
