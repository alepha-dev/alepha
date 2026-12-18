import { Button, useToast } from "@alepha/ui";
import { useAction, useClient, useQueryClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { LoaderCircle, Wrench } from "lucide-react";
import { useState } from "react";

import type { HostJobController } from "../../../../../api/controllers/HostJobController.ts";
import type { DashboardCardValue } from "../../../../../api/schemas/dashboardCardValueSchema.ts";
import { jobHref } from "../../../../../api/schemas/jobHref.ts";

export interface DashboardTileRowActionProps {
  action: NonNullable<
    NonNullable<DashboardCardValue["rows"]>[number]["action"]
  >;
}

/**
 * Direct inline action for a dashboard list row (e.g. **Fix PR** on Needs you
 * pull-request attention items, #Q5545). Rendered as a sibling of the row link
 * button so interactive controls are never nested.
 */
const DashboardTileRowAction = (props: DashboardTileRowActionProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const jobApi = useClient<HostJobController>();
  const queryClient = useQueryClient();
  const [started, setStarted] = useState<
    | {
        action: DashboardTileRowActionProps["action"];
        jobId: string;
        sessionRoomId?: string;
      }
    | undefined
  >();

  const { action } = props;
  const fixPr = useAction<[], void>(
    {
      handler: async () => {
        const res = await jobApi.fixProjectPullRequest({
          params: { projectId: action.projectId, number: action.number },
        });
        setStarted({
          action,
          jobId: res.jobId,
          ...(res.roomId ? { sessionRoomId: res.roomId } : {}),
        });
        toaster.success(
          tr("statusBar.prs.fixStarted", { args: [String(action.number)] }),
        );
        queryClient.invalidate(["project-status-bar", action.projectId]);
        queryClient.invalidate(["host-jobs-header", action.projectId]);
      },
    },
    [action, jobApi, queryClient, toaster, tr],
  );

  // Scope optimistic job id to the action snapshot that started it so fresh
  // server row data never leaves the row stuck on "Fixing…".
  const activeJobId =
    (started?.action === action ? started.jobId : undefined) ?? action.jobId;
  const activeSessionRoomId =
    (started?.action === action ? started.sessionRoomId : undefined) ??
    action.sessionRoomId;
  if (activeJobId) {
    if (action.projectSlug) {
      return (
        <Link
          href={jobHref(action.projectSlug, {
            id: activeJobId,
            ...(activeSessionRoomId
              ? { sessionRoomId: activeSessionRoomId }
              : {}),
          })}
          className="text-primary inline-flex shrink-0 items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium hover:underline"
          data-testid={`tile-row-fixing-pr-${action.number}`}
        >
          <LoaderCircle className="size-3 motion-safe:animate-spin" />
          {tr("statusBar.prs.fixing")}
        </Link>
      );
    }
    return (
      <span
        className="text-muted-foreground inline-flex shrink-0 items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium"
        data-testid={`tile-row-fixing-pr-${action.number}`}
      >
        <LoaderCircle className="size-3 motion-safe:animate-spin" />
        {tr("statusBar.prs.fixing")}
      </span>
    );
  }

  return (
    <Button
      type="button"
      size="xs"
      variant="minimal"
      loading={fixPr.loading}
      disabled={fixPr.loading}
      onClick={() => void fixPr.run()}
      className="shrink-0"
      data-testid={`tile-row-fix-pr-${action.number}`}
    >
      <Wrench className="size-3" />
      {tr("statusBar.prs.fix")}
    </Button>
  );
};

export default DashboardTileRowAction;
