import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import { machineStatsRangeSchema } from "./machineStatsRangeSchema.ts";

export interface MachineMetricsRangeProps {
  range: z.Infer<typeof machineStatsRangeSchema>;
  onChange: (range: string) => void;
}

/**
 * The range select, seeded from the range the URL holds.
 */
const MachineMetricsRange = (props: MachineMetricsRangeProps) => {
  const { tr } = useI18n();
  const form = useForm(
    {
      schema: z.object({ range: machineStatsRangeSchema }),
      initialValues: { range: props.range },
      keepDirty: false,
      handler: async () => {},
      onChange: (key, value) => {
        if (key === "range" && typeof value === "string") props.onChange(value);
      },
    },
    [],
  );
  return (
    <Control
      input={form.input.range}
      label=""
      inputProps={{ "aria-label": tr("machine.stats.range") }}
      minimal
      size="xs"
      triggerClassName="w-auto"
      items={machineStatsRangeSchema.options.map((value) => ({
        value,
        label: tr(`machine.stats.range.${value}`),
      }))}
    />
  );
};

export default MachineMetricsRange;
