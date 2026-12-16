import { Badge, Button, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { useAction } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { useState } from "react";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { hostRenameFormSchema } from "../shared/hostRenameFormSchema.ts";
import { useRank } from "../shared/useRank.ts";
import { inventoryPart, useMachine } from "./useMachine.ts";

export interface MachineGeneralSectionProps {
  machine: MachineDetail;
}

/**
 * A machine's General section (#Q5299, from #Q5091's rename card): its
 * Display name and its Address (the slug its console lives at), saved
 * together with `updateMachine`, and whether it is this project's default
 * machine. A new slug moves the console to its new address.
 *
 * The default is the project's own setting, so its rank decides, the
 * machine home or borrowed, as on Settings > Machines; only one that runs
 * jobs can be it.
 */
const MachineGeneralSection = (props: MachineGeneralSectionProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const router = useRouter();
  const { can } = useRank();
  const { api, project, refetch } = useMachine();
  const [initialValues] = useState(() => ({
    slug: props.machine.slug,
    label: props.machine.label ?? "",
  }));
  const form = useForm({
    id: `machine-general-${props.machine.id}`,
    schema: hostRenameFormSchema,
    initialValues,
    handler: () => undefined,
  });
  const values = useFormValues(form);
  const slug = values.slug?.trim() ?? "";
  const label = values.label?.trim() ?? "";
  const changed =
    slug !== props.machine.slug || label !== (props.machine.label ?? "");

  const save = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        const updated = await api.updateMachine({
          params: { projectId: project.id, machine: props.machine.id },
          body: {
            ...(slug && slug !== props.machine.slug ? { slug } : {}),
            label: label || null,
          },
        });
        toaster.success(tr("machine.settings.renamed"));
        if (updated.slug !== props.machine.slug && project.slug) {
          await router.push("machineSettings", {
            params: { projectSlug: project.slug, machineSlug: updated.slug },
          });
          return;
        }
        await refetch();
      },
    },
    [api, project, props.machine, slug, label, router, refetch, toaster, tr],
  );

  const makeDefault = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        await api.setDefaultMachine({
          params: { projectId: project.id, machine: props.machine.id },
        });
        toaster.success(
          tr("machines.toast.default", { args: [props.machine.slug] }),
        );
        await refetch();
      },
    },
    [api, project, props.machine, refetch, toaster, tr],
  );

  const canEdit = props.machine.can.update;
  const runsJobs = Boolean(inventoryPart(props.machine, "runners"));
  return (
    <SettingsSection id="general" title={tr("machine.settings.general")}>
      <SettingsRow
        label={tr("machine.settings.label")}
        description={tr("machine.settings.label.description")}
        htmlFor={form.input.label.props.id}
      >
        <div className="w-full sm:w-72">
          <Control
            input={form.input.label}
            label=""
            disabled={!canEdit || save.loading}
            inputProps={{ "data-testid": "machine-label" }}
          />
        </div>
      </SettingsRow>
      <SettingsRow
        label={tr("machine.settings.slug")}
        description={tr("machine.settings.slug.description")}
        htmlFor={form.input.slug.props.id}
      >
        <div className="w-full sm:w-72">
          <Control
            input={form.input.slug}
            label=""
            disabled={!canEdit || save.loading}
            inputProps={{ "data-testid": "machine-slug" }}
          />
        </div>
      </SettingsRow>
      {canEdit && (
        <SettingsRow label="">
          <Button
            type="button"
            loading={save.loading}
            disabled={!changed || !slug}
            onClick={() => void save.run()}
            data-testid="machine-rename-save"
          >
            {tr("machine.settings.save")}
          </Button>
        </SettingsRow>
      )}
      <SettingsRow
        label={tr("machine.settings.default")}
        description={tr("machine.settings.default.description")}
      >
        {props.machine.default ? (
          <Badge variant="secondary" data-testid="machine-default">
            {tr("machines.default")}
          </Badge>
        ) : (
          <Button
            type="button"
            variant="outlined"
            loading={makeDefault.loading}
            disabled={!can("machine:update") || !runsJobs}
            onClick={() => void makeDefault.run()}
            data-testid="machine-make-default"
          >
            {tr("machines.action.default")}
          </Button>
        )}
      </SettingsRow>
    </SettingsSection>
  );
};

export default MachineGeneralSection;
