import { Button, CardContent, useToast } from "@alepha/ui";
import { SettingsSection } from "@alepha/ui/settings";
import type { ProjectMachineController } from "@lore/core/api";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Server } from "lucide-react";
import { useState } from "react";

export interface CiDefaultMachineCardProps {
  projectId?: number;
}

/**
 * Project Settings > General > CI card for picking the project's preferred
 * CI runner machine (`projects.defaultCiMachineId`, #E231, #Q5508).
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

  const [draftId, setDraftId] = useState<string | null>(null);
  const selectedId = draftId ?? defaultQuery.data?.defaultCiMachineId ?? "";

  const saveAction = useAction(
    {
      handler: async () => {
        if (!projectId) return;
        await machineApi.setDefaultCiMachine({
          params: { projectId },
          body: { machineId: selectedId || null },
        });
        setDraftId(null);
        queryClient.invalidate(defaultKey);
        toast.success(tr("code.ci.defaultMachine.saved"));
      },
    },
    [projectId, selectedId],
  );

  if (!projectId || !canRead) return null;

  const machines = machinesQuery.data?.items ?? [];

  return (
    <SettingsSection
      title={tr("code.ci.defaultMachine.title")}
      description={tr("code.ci.defaultMachine.description")}
    >
      <CardContent className="flex flex-col gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Server className="text-muted-foreground size-4 shrink-0" />
          <select
            aria-label={tr("code.ci.defaultMachine.label")}
            disabled={!canUpdate}
            value={selectedId}
            onChange={(e) => setDraftId(e.target.value)}
            className="border-input bg-background min-w-[240px] rounded-md border px-3 py-1.5 text-sm"
          >
            <option value="">{tr("code.ci.defaultMachine.automatic")}</option>
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.slug}
                {m.label ? ` (${m.label})` : ""}
              </option>
            ))}
          </select>
          {canUpdate && (
            <Button
              type="button"
              size="sm"
              loading={saveAction.loading}
              onClick={() => saveAction.run()}
            >
              {tr("code.ci.defaultMachine.save")}
            </Button>
          )}
        </div>
      </CardContent>
    </SettingsSection>
  );
};
