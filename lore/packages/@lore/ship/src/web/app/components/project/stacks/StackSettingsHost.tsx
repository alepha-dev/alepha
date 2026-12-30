import { useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow } from "@alepha/ui/settings";
import { useRank } from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQueryClient } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { StackController } from "../../../../../api/controllers/StackController.ts";
import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackResource } from "../../../../../api/schemas/stackResourceSchema.ts";
import type { StackTarget } from "./stackTarget.ts";

export interface StackSettingsHostProps {
  target: StackTarget;
  stack: StackResource;
  environment: StackEnvironmentResource;
  machines: Array<{ id: string; slug: string; label?: string }>;
}

/**
 * The machine this environment deploys to. ⚠️ It writes the environment's own
 * machine and never the stack's default, which would move every environment
 * without one of its own. Clearing it goes back to that default.
 */
const StackSettingsHost = (props: StackSettingsHostProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const toaster = useToast();
  const api = useClient<StackController>();
  const queries = useQueryClient();
  const { stack, environment, machines } = props;
  const current = environment.machineId ?? CLEARED;

  const form = useForm({
    id: `stack-settings-host-${environment.id}`,
    schema: z.object({ machineId: z.text() }),
    initialValues: { machineId: current },
    // The field follows the server: a refusal goes back to what is stored.
    keepDirty: false,
    submitOnChange: true,
    handler: async ({ machineId }) => {
      if (machineId === current) return;
      await api.updateStackEnvironment({
        params: props.target,
        body: { machineId: machineId === CLEARED ? null : machineId },
      });
      queries.invalidate(["stacks", props.target.projectId]);
      toaster.success(tr("app.settings.host.saved"));
    },
  });
  const { loading } = useFormState(form, ["loading"]);

  const fallback = machines.find((it) => it.id === stack.machineId)?.slug;

  return (
    <SettingsRow
      label={tr("app.settings.host.label")}
      description={tr("stacks.settings.host.rowDescription")}
    >
      <Control
        select
        input={form.input.machineId}
        label=""
        disabled={!can("deploy:manage") || loading}
        triggerClassName="w-full sm:w-72"
        inputProps={{ "aria-label": tr("app.settings.host.label") }}
        items={[
          {
            value: CLEARED,
            label: fallback
              ? tr("stacks.settings.host.default", { args: [fallback] })
              : tr("app.settings.host.clear"),
          },
          ...machines.map((machine) => ({
            value: machine.id,
            label: machine.label
              ? `${machine.slug} (${machine.label})`
              : machine.slug,
          })),
        ]}
      />
    </SettingsRow>
  );
};

export default StackSettingsHost;

/**
 * The value the select carries for "no machine of its own": Base UI reads `""`
 * as nothing selected and would show the placeholder instead of the row.
 */
const CLEARED = "__none__";
