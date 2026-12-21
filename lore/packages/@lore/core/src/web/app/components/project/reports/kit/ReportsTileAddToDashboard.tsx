import { DropdownMenuItem, useToast } from "@alepha/ui";
import { useAction, useClient, useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { LayoutGrid } from "lucide-react";

import type { ProjectDashboardController } from "../../../../../../api/controllers/ProjectDashboardController.ts";
import { DashboardMetricCatalog } from "../../../../../../api/schemas/DashboardMetricCatalog.ts";
import type { DashboardScope } from "../../../../../../api/schemas/dashboardScopeSchema.ts";
import { currentProjectAtom } from "../../../../atoms/currentProjectAtom.ts";
import { projectAnswers } from "../../../dashboard/dashboardEligibility.ts";
import { useRank } from "../../../shared/useRank.ts";

/**
 * The dashboard metric that shows what a report tile shows.
 */
export interface ReportsTileMetric {
  key: string;
  /**
   * What it is about, when that is not the project: one release.
   */
  scope?: DashboardScope;
}

export interface ReportsTileAddToDashboardProps {
  metric: ReportsTileMetric;
}

/**
 * "Add to dashboard" in a tile's menu (#Q5982): the matching metric, as a card
 * of the project's first dashboard. Absent for who may not edit the dashboard,
 * or may not read the metric.
 */
const ReportsTileAddToDashboard = (props: ReportsTileAddToDashboardProps) => {
  const { tr } = useI18n();
  const rank = useRank();
  const toaster = useToast();
  const catalog = useInject(DashboardMetricCatalog);
  const boardApi = useClient<ProjectDashboardController>();
  const [project] = useStore(currentProjectAtom);
  const { key, scope } = props.metric;
  const metric = catalog.find(key);

  const add = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        const params = { projectId: project.id };
        const stored = await boardApi.listProjectDashboardCards({ params });
        // Until somebody edits it the dashboard is computed. One stored card
        // would replace all of it, so its tiles are stored first.
        if (stored.cards.length === 0) {
          await boardApi.customizeProjectDashboard({ params });
        }
        await boardApi.addProjectDashboardCard({
          params,
          body: {
            metric: key,
            scope: scope ?? { kind: "projects", projectIds: [project.id] },
          },
        });
        toaster.success(tr("reports.tile.added"));
      },
    },
    [boardApi, project, key, scope, toaster, tr],
  );

  if (
    !metric?.boards.includes("project") ||
    !projectAnswers(metric, project) ||
    !rank.can("project:update") ||
    (metric.requires && !rank.can(metric.requires))
  ) {
    return null;
  }

  return (
    <DropdownMenuItem disabled={add.loading} onClick={() => void add.run()}>
      <LayoutGrid className="text-muted-foreground size-3.5" />
      {tr("reports.tile.addToDashboard")}
    </DropdownMenuItem>
  );
};

export default ReportsTileAddToDashboard;
