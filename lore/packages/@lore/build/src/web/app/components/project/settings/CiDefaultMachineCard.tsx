import { useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import type { ProjectMachineController } from "@lore/core/api";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { z } from "alepha";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

const defaultMachineFormSchema = z.object({
  machineId: z.string().optional(),
});

export interface CiDefaultMachineCardProps {
  projectId?: number;
}

/**
 * Project Settings > Pipelines > Options, the project's preferred CI runner
 * machine (`projects.defaultCiMachineId`, #E231, #Q5508), saved as it is
 * picked (#Q6207).
 */
export const CiDefaultMachineCard = (props: CiDefaultMachineCardProps) => {
  const [project] = useStore(currentProjectAtom);
  const projectId = props.projectId ?? project?.id;
  const { tr } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const machineApi = useClient<ProjectMachineController>();

  const canRead = project ? canInProject(project, "machine:read") : false;
  const canUpdate = project ? canInProject(project, "machine:update") : false;

  const defaultKey = ["project-default-ci-machine", projectId];

  const machinesQuery = useQuery(
    {
      key: ["project-machines-ci-picker", projectId],
      enabled: Boolean(projectId && canRead),
      handler: () =>
        machineApi.listMachines({
          params: { projectId: projectId! },
        }),
    },
    [projectId, canRead],
  );

  const defaultQuery = useQuery(
    {
      key: defaultKey,
      enabled: Boolean(projectId && canRead),
      handler: () =>
        machineApi.getDefaultCiMachine({
          params: { projectId: projectId! },
        }),
    },
    [projectId, canRead],
  );

  const savedId = defaultQuery.data?.defaultCiMachineId ?? "";
  const saveAction = useAction<[machineId: string | null], void>(
    {
      handler: async (_context, machineId) => {
        if (!projectId) return;
        try {
          await machineApi.setDefaultCiMachine({
            params: { projectId },
            body: { machineId },
          });
          toast.success(tr("code.ci.defaultMachine.saved"));
        } catch (error) {
          form.setInitialValues({ machineId: savedId });
          throw error;
        }
        queryClient.invalidate(defaultKey);
      },
    },
    [projectId, savedId],
  );
  const form = useForm(
    {
      schema: defaultMachineFormSchema,
      initialValues: { machineId: savedId },
      handler: () => {},
      onChange: (_key, value) => {
        const machineId = value ? String(value) : null;
        if (machineId !== (savedId || null)) void saveAction.run(machineId);
      },
    },
    [savedId],
  );

  if (!projectId || !canRead) return null;

  const machines = machinesQuery.data?.items ?? [];

  return (
    <SettingsSection title={tr("code.ci.defaultMachine.section")}>
      <SettingsRow
        label={tr("code.ci.defaultMachine.title")}
        description={tr("code.ci.defaultMachine.description")}
      >
        <Control
          input={form.input.machineId}
          label=""
          inputProps={{ "aria-label": tr("code.ci.defaultMachine.title") }}
          placeholder={tr("code.ci.defaultMachine.automatic")}
          clearable
          size="sm"
          triggerClassName="w-64 max-w-full"
          disabled={!canUpdate || saveAction.loading}
          items={machines.map((m) => ({
            value: m.id,
            label: m.label ? `${m.slug} (${m.label})` : m.slug,
          }))}
        />
      </SettingsRow>
    </SettingsSection>
  );
};
