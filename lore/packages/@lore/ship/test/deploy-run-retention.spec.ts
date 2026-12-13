import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { DeployJobs } from "../src/api/index.ts";

/**
 * How long `job_executions` keeps a deploy's run.
 *
 * The `deployments` row holds every deploy's history and log, so a
 * successful run's execution is a duplicate: kept a week, it shows in the
 * Jobs view, and a month of them was ~11 MB on D1. A failed run is kept the
 * month, for whoever looks into it.
 */
describe("deploys.run retention", () => {
  it("keeps successes 7 days and failures 30 days", ({ expect }) => {
    const alepha = Alepha.create();
    const retention = alepha.inject(DeployJobs).runDeploy.options.retention;

    expect(retention).toEqual({ ok: { days: 7 }, error: { days: 30 } });
  });
});
