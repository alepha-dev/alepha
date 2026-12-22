import { useDialog, useToast } from "@alepha/ui";
import type { BulkActionContext } from "@alepha/ui/table";
import { useAction, useClient, useQueryClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { CiPipelineController } from "../../../../../../api/controllers/CiPipelineController.ts";
import type { CiPipeline } from "../../../../../../api/schemas/ciPipelineSchema.ts";

/**
 * Enable, disable and delete, for one pipeline or a selection of them
 * (#Q6129). Each pipeline is its own request: when one is refused the others
 * already went through, so the list is read again whatever happens.
 */
export const useCiPipelineActions = (projectId: number | undefined) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const toast = useToast();
  const queryClient = useQueryClient();
  const pipelineApi = useClient<CiPipelineController>();

  const refresh = () => queryClient.invalidate(["ci-pipelines", projectId]);

  const enable = useAction<
    [pipelines: CiPipeline[], enabled: boolean, ctx?: BulkActionContext],
    void
  >(
    {
      handler: async (_ctx, pipelines, enabled, ctx) => {
        if (!projectId) return;
        try {
          for (const pipeline of pipelines) {
            if (pipeline.enabled === enabled) continue;
            await pipelineApi.updateCiPipeline({
              params: { projectId, pipelineSlug: pipeline.slug },
              body: { enabled },
            });
          }
          ctx?.clearSelection();
        } finally {
          refresh();
        }
      },
    },
    [projectId],
  );

  const remove = useAction<
    [pipelines: CiPipeline[], ctx?: BulkActionContext],
    void
  >(
    {
      handler: async (_ctx, pipelines, ctx) => {
        if (!projectId || pipelines.length === 0) return;
        const names = pipelines.map((it) => it.name).join(", ");
        const ok = await dialog.confirm({
          title: tr("code.ci.pipeline.deleteTitle"),
          description: tr("code.ci.pipeline.deleteDescription", {
            args: [names],
          }),
          confirmLabel: tr("code.ci.pipeline.delete"),
          destructive: true,
        });
        if (!ok) return;
        try {
          for (const pipeline of pipelines) {
            await pipelineApi.deleteCiPipeline({
              params: { projectId, pipelineSlug: pipeline.slug },
            });
          }
          ctx?.clearSelection();
          toast.success(tr("code.ci.pipeline.deleted", { args: [names] }));
        } finally {
          refresh();
        }
      },
    },
    [projectId],
  );

  return {
    /**
     * One of them is running: another call of the same would be dropped, so
     * the row's controls are disabled meanwhile.
     */
    loading: enable.loading || remove.loading,
    setEnabled: (
      pipelines: CiPipeline[],
      enabled: boolean,
      ctx?: BulkActionContext,
    ) => enable.run(pipelines, enabled, ctx),
    remove: (pipelines: CiPipeline[], ctx?: BulkActionContext) =>
      remove.run(pipelines, ctx),
  };
};
