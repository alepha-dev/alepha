import {
  Button,
  Card,
  CardContent,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { settingsCardEdge } from "@alepha/ui/settings";
import { useAction } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import { machineConfigFormSchema } from "./machineConfigFormSchema.ts";
import { useMachine } from "./useMachine.ts";

export interface MachineAdvancedSectionProps {
  machine: MachineDetail;
}

/**
 * The configuration Lore holds for a machine, as JSON (#Q5091), sent to
 * the machine as a new revision by `configureMachine`. Folded under
 * Advanced since #Q5299: the sections above edit the keys they know, and
 * this is for the rest (Bay's configuration objects are loose). The secrets
 * Lore holds are listed by key only, and kept when left out.
 */
const MachineAdvancedSection = (props: MachineAdvancedSectionProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const { api, project, refetch } = useMachine();
  const [error, setError] = useState<string | undefined>();
  const [initialValues] = useState(() => ({
    config: JSON.stringify(props.machine.config ?? {}, null, 2),
  }));
  const form = useForm({
    schema: machineConfigFormSchema,
    initialValues,
    handler: () => undefined,
  });
  const values = useFormValues(form);
  const save = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        setError(undefined);
        let config: unknown;
        try {
          config = JSON.parse(values.config ?? "{}");
        } catch (caught) {
          setError(
            tr("machine.settings.config.invalid", {
              args: [caught instanceof Error ? caught.message : String(caught)],
            }),
          );
          return;
        }
        if (!config || typeof config !== "object" || Array.isArray(config)) {
          setError(tr("machine.settings.config.object"));
          return;
        }
        const { revision } = await api.configureMachine({
          params: { projectId: project.id, machine: props.machine.id },
          body: { config: config as Record<string, unknown> },
        });
        toaster.success(
          tr("machine.settings.config.saved", { args: [String(revision)] }),
        );
        await refetch();
      },
    },
    [api, project, props.machine.id, values.config, refetch, toaster, tr],
  );
  const disabled = !props.machine.can.update || save.loading;
  return (
    <Collapsible id="advanced" className="flex flex-col gap-2">
      <CollapsibleTrigger chevron data-testid="machine-advanced">
        {tr("machine.settings.advanced")}
      </CollapsibleTrigger>
      {/* The panel clips what it holds: 4px of room on each side for the
          card's edge and shadow, taken back by the margin, so it stays
          aligned with the cards above (#Q6846). */}
      <CollapsiblePanel className="-m-1">
        <div className="p-1">
          <Card className={settingsCardEdge}>
            <CardContent className="flex flex-col gap-3">
              <p className="text-muted-foreground text-xs">
                {tr("machine.settings.advanced.description")}
              </p>
              <Control
                area
                rows={12}
                input={form.input.config}
                label={tr("machine.settings.config")}
                disabled={disabled}
                inputProps={{
                  className: "font-mono text-xs",
                  "data-testid": "machine-config",
                }}
              />
              {props.machine.configSecretKeys.length > 0 && (
                <p className="text-muted-foreground text-xs">
                  {tr("machine.settings.config.secrets", {
                    args: [props.machine.configSecretKeys.join(", ")],
                  })}
                </p>
              )}
              {error && <p className="text-danger-text text-sm">{error}</p>}
              {props.machine.can.update && (
                <div>
                  <Button
                    type="button"
                    loading={save.loading}
                    onClick={() => void save.run()}
                    data-testid="machine-config-save"
                  >
                    {tr("machine.settings.config.save")}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
};

export default MachineAdvancedSection;
