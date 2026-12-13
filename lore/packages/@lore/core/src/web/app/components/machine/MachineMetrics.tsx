import { AccountPage } from "@alepha/ui/account";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useForm, useFormQuerySync, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouterState } from "alepha/react/router";

import type { I18n } from "../../services/I18n.ts";
import MachineMetricsChart from "./MachineMetricsChart.client.tsx";
import { machineStatsRangeSchema } from "./machineStatsRangeSchema.ts";

/**
 * A machine's Metrics tab (#Q5091): CPU, memory and disk, and the load,
 * from the stats frames it sent, over the range kept in `?range=`.
 */
const MachineMetrics = () => {
  const { tr } = useI18n<I18n, "en">();
  const state = useRouterState();
  const asked = machineStatsRangeSchema.safeParse(state.query?.range);
  const form = useForm(
    {
      schema: z.object({ range: machineStatsRangeSchema }),
      initialValues: { range: asked.success ? asked.data : "recent" },
      handler: () => {},
    },
    [],
  );
  useFormQuerySync(form, { keys: ["range"] });
  const values = useFormValues(form);
  const parsed = machineStatsRangeSchema.safeParse(values.range);
  const range = parsed.success ? parsed.data : "recent";
  return (
    <AccountPage variant="form" className="max-w-5xl gap-4">
      <div data-testid="machine-stats-range">
        <Control
          segmented
          input={form.input.range}
          label={tr("machine.stats.range")}
          items={machineStatsRangeSchema.options.map((value) => ({
            value,
            label: tr(`machine.stats.range.${value}`),
          }))}
        />
      </div>
      <MachineMetricsChart range={range} />
    </AccountPage>
  );
};

export default MachineMetrics;
