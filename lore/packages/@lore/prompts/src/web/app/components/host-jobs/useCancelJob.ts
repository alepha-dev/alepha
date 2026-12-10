import { useDialog } from "@alepha/ui";
import type { HostJobController } from "@lore/core/api";
import type { I18n } from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRef } from "react";

/**
 * Cancel a job, asked first (#Q4493): a cancel kills the agent mid-run.
 * The one confirm-and-cancel the job page, the side panel and the jobs
 * table share (#Q4916): `run(jobId)` asks, then calls `cancelJob`, then
 * `after` (a refetch). Answers whether the job was cancelled.
 */
export const useCancelJob = (after?: (jobId: string) => unknown) => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<HostJobController>();
  const dialog = useDialog();
  // The latest callback, never a stale one, without a new action per render.
  const then = useRef(after);
  then.current = after;
  return useAction<[jobId: string], boolean>(
    {
      handler: async (_ctx, jobId) => {
        const ok = await dialog.confirm({
          title: tr("jobs.cancel.title"),
          description: tr("jobs.cancel.confirm"),
          confirmLabel: tr("jobs.cancel.yes"),
          cancelLabel: tr("jobs.cancel.no"),
          destructive: true,
        });
        if (!ok) return false;
        await api.cancelJob({ params: { jobId } });
        await then.current?.(jobId);
        return true;
      },
    },
    [api],
  );
};
