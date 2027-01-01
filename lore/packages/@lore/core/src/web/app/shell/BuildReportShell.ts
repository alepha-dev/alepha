import { $inject } from "alepha";
import { AppWindow } from "lucide-react";

import { useReportsValues } from "../components/project/reports/kit/useReportsValues.ts";
import { ReportsTabRegistry } from "../registries/ReportsTabRegistry.ts";

/**
 * The apps the branch has sizes of.
 */
const useReportAppOptions = () => useReportsValues("app");

/**
 * The Build tab in the Reports bar (#Q6818), while Reports' `build` option is
 * on. Its `branch` filter is the one `QualityShell` registers.
 */
export class BuildReportShell {
  protected readonly reports = $inject(ReportsTabRegistry);

  constructor() {
    this.reports.register({
      route: "reportsBuild",
      labelKey: "project.reports.nav.build",
      order: 9.87,
      needs: "reports",
      option: "build",
      filters: ["period", "compare", "branch", "app"],
    });
    this.reports.registerFilter({
      key: "app",
      labelKey: "reports.filter.app",
      emptyKey: "reports.filter.app.all",
      icon: AppWindow,
      needs: "reports",
      useOptions: useReportAppOptions,
    });
  }
}
