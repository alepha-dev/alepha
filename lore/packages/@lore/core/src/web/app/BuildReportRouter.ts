import { $inject, Alepha } from "alepha";
import { $page } from "alepha/react/router";
import { $client } from "alepha/server/links";

import type { BuildReportsController } from "../../api/controllers/BuildReportsController.ts";
import { reportsUrlSchema } from "../../api/schemas/reportsUrlSchema.ts";
import { currentProjectAtom } from "./atoms/currentProjectAtom.ts";
import { CoreRouter } from "./CoreRouter.ts";
import { ReportsTabRegistry } from "./registries/ReportsTabRegistry.ts";
import { ReportsUrlQuery } from "./services/ReportsUrlQuery.ts";

/**
 * The Build tab of Reports (#Q6818). Core's, beside Quality: a project has it
 * with the Build capability off.
 */
export class BuildReportRouter {
  core = $inject(CoreRouter);
  alepha = $inject(Alepha);
  buildApi = $client<BuildReportsController>();
  reportsUrl = $inject(ReportsUrlQuery);
  reportsTabs = $inject(ReportsTabRegistry);

  reportsBuild = $page({
    parent: this.core.projectReports,
    name: "reportsBuild",
    prefetch: true,
    path: "/build",
    schema: { query: reportsUrlSchema },
    lazy: () => import("./components/project/reports/ReportsBuild.client.tsx"),
    loader: async ({ query }) => {
      const build = await this.buildApi.getReportsBuild(
        {
          params: { id: this.alepha.store.get(currentProjectAtom)?.id ?? -1 },
          query: this.reportsUrl.toQuery(
            query,
            this.reportsTabs.honours("reportsBuild"),
          ),
        },
        this.reportsUrl.options,
      );
      const options = (values: string[]) =>
        values.map((value) => ({ value, label: value }));
      this.reportsUrl.offer({
        branch: options(build.branches),
        app: options(build.apps),
      });
      return { build };
    },
  });
}
