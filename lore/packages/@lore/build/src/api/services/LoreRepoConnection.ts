import {
  CodeRepositoryService,
  ProjectCapabilityHooks,
  ProjectSecurityService,
} from "@lore/core/api";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { codeRepositories } from "../entities/codeRepositories.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";

/**
 * Build on means a working Lore repository (#Q5850, epic #E248): turning
 * `build` on creates the project's repository and connects it, through the
 * same `project_repositories` row and `projects.repositoryUrl` /
 * `projects.repositoryProvider` columns `lore repo connect --provider lore`
 * wrote, so every reader (agent jobs, the lander, landing on complete,
 * bots) finds it with no connect step.
 *
 * A project connected to GitHub or GitLab keeps that connection: nothing is
 * written for it, and it moves with Move to Lore. The projects that had
 * Build on before are connected once per process, when the app is ready
 * ({@link backfill}); a second run writes nothing.
 */
export class LoreRepoConnection {
  protected readonly log = $logger();
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly code = $inject(CodeRepositoryService);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly rows = $repository(codeRepositories);

  constructor() {
    $inject(ProjectCapabilityHooks).register({
      key: "build",
      name: "build.lore-connection",
      enabled: async ({ projectId, userId }) => {
        await this.repositories.ensureDefault(projectId, userId);
        await this.code.ensureLoreConnection(projectId, userId);
      },
    });
  }

  protected readonly onReady = $hook({
    on: "ready",
    handler: async () => {
      try {
        const connected = await this.backfill();
        if (connected > 0) {
          this.log.info("Connected projects to their Lore repository", {
            connected,
          });
        }
      } catch (error) {
        this.log.warn("The Lore repository backfill failed", { error });
      }
    },
  });

  /**
   * Connects every project with Build on, a Lore repository and no live
   * connection; answers how many it connected.
   */
  public async backfill(): Promise<number> {
    const rows = await this.rows.findMany({});
    let connected = 0;
    for (const row of rows) {
      const on = await this.security.hasCapabilityOrRefresh(
        row.projectId,
        "build",
      );
      if (on && (await this.code.ensureLoreConnection(row.projectId))) {
        connected += 1;
      }
    }
    return connected;
  }
}
