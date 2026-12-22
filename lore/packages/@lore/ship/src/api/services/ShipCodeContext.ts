import {
  type CodeContextDeployment,
  CodeContextRegistry,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { appInstances } from "../entities/appInstances.ts";
import { DeployedBuildService } from "./DeployedBuildService.ts";

/**
 * Ship's half of the Code pages' context (#E257): the commit each copy of
 * the project's apps runs, read the way the Apps list reads it. A copy never
 * deployed, or deployed from bytes with no commit, is left out. Listed,
 * since nothing injects it.
 */
export class ShipCodeContext {
  protected readonly registry = $inject(CodeContextRegistry);
  protected readonly builds = $inject(DeployedBuildService);
  protected readonly instances = $repository(appInstances);

  constructor() {
    this.registry.register({
      deployments: (projectId) => this.deploymentsOf(projectId),
    });
  }

  protected async deploymentsOf(
    projectId: number,
  ): Promise<CodeContextDeployment[]> {
    const copies = await this.instances.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["id", "app", "env", "url"],
    });
    const builds = await this.builds.latest(copies.map((it) => it.id));
    return copies.flatMap((copy) => {
      const build = builds.get(copy.id);
      if (!build?.commitSha) return [];
      return [
        {
          app: copy.app,
          env: copy.env,
          ...(copy.url ? { url: copy.url } : {}),
          commitSha: build.commitSha,
          dirty: Boolean(build.dirty),
          at: build.finishedAt ?? build.at,
        },
      ];
    });
  }
}
