import { useDialog, useToast } from "@alepha/ui";
import type { HostJobController } from "@lore/core/api";
import { useAction, useClient, useQueryClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRef } from "react";

export interface UseJobsFreezeOptions {
  projectId: number | undefined;
  /**
   * Queued jobs shown in the freeze confirmation dialog.
   */
  queuedCount: number;
  /**
   * Called right before opening the freeze confirmation dialog (for example,
   * closing an open Popover so the confirm dialog never stacks against it).
   */
  onBeforeConfirm?: () => void;
}

/**
 * Freeze or unfreeze a project's jobs (#Q4917, #Q5654), shared between
 * `PromptJobsTable` and the footer `PromptJobsButton` popover. Confirms
 * before freezing (reporting how many queued jobs are cancelled), calls
 * `setJobsFrozen`, toasts the outcome, and invalidates both
 * `["host-jobs-header", projectId]` and `["host-jobs", projectId]` so both
 * surfaces stay in sync.
 */
export const useJobsFreeze = (options: UseJobsFreezeOptions) => {
  const { tr } = useI18n();
  const api = useClient<HostJobController>();
  const dialog = useDialog();
  const toaster = useToast();
  const queries = useQueryClient();
  const latest = useRef(options);
  latest.current = options;

  return useAction<[frozen: boolean], boolean>(
    {
      handler: async (_ctx, frozen) => {
        const { projectId, queuedCount, onBeforeConfirm } = latest.current;
        if (projectId === undefined) return false;
        if (frozen) {
          onBeforeConfirm?.();
          const sure = await dialog.confirm({
            title: tr("jobs.freeze.title"),
            description: tr("jobs.freeze.description", {
              args: [String(queuedCount)],
            }),
            confirmLabel: tr("jobs.freeze"),
          });
          if (!sure) return false;
        }
        const out = await api.setJobsFrozen({
          params: { projectId },
          body: { frozen },
        });
        toaster.success(
          frozen
            ? tr("jobs.freeze.done", { args: [String(out.cancelled)] })
            : tr("jobs.unfreeze.done"),
        );
        queries.invalidate(["host-jobs-header", projectId]);
        queries.invalidate(["host-jobs", projectId]);
        return true;
      },
    },
    [api, queries],
  );
};
