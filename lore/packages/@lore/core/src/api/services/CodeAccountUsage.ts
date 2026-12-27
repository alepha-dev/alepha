import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider } from "alepha/orm";

import type { Account } from "../entities/accounts.ts";
import {
  type ProjectRepository,
  projectRepositories,
} from "../entities/projectRepositories.ts";
import { projects } from "../entities/projects.ts";
import { CODE_CAPABILITY } from "../schemas/codeProviderSchema.ts";
import {
  type AccountReference,
  AccountUsageRegistry,
} from "./AccountUsageRegistry.ts";
import { GitHubTokenService } from "./GitHubTokenService.ts";
import { LoreAudits } from "./LoreAudits.ts";

/**
 * What uses a `code` account (#E208), told to `AccountUsageRegistry`: the
 * repositories connected through it (`project_repositories.codeAccountId`),
 * each a use of `code` in its project.
 *
 * - A connected repository refuses the account's delete, ending the loan to
 *   its project, and a narrowing that drops `code`.
 * - Once a project lost the account anyway (`onUnlent`: the account moved
 *   away), or the account was revoked (`onRevoked`), its repositories are
 *   left disconnected, saying why, and no token minted for them outlives it:
 *   a pin that fails every webhook and every job helps nobody.
 *
 * A disconnected row keeps its `codeAccountId`, for the record; it is not a
 * use. Nothing injects it: `LoreCoreApi` lists it.
 */
export class CodeAccountUsage {
  protected readonly log = $logger();
  protected readonly usage = $inject(AccountUsageRegistry);
  protected readonly rows = $repository(projectRepositories);
  protected readonly projects = $repository(projects);
  protected readonly tokens = $inject(GitHubTokenService);
  protected readonly audits = $inject(LoreAudits);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected readonly releasedListeners: ReleasedConnectionListener[] = [];

  constructor() {
    this.usage.registerReferences((accountId) => this.references(accountId));
    this.usage.onUnlent(async (accountId, projectId) => {
      await this.release(accountId, "unlent", { projectId });
    });
    this.usage.onRevoked(async (account) => {
      await this.release(account.id, "revoked", { account });
    });
  }

  /**
   * The repositories connected through an account, named by their full
   * path. A deleted project's rows are not counted.
   */
  async references(accountId: string): Promise<AccountReference[]> {
    const rows = await this.connected(accountId);
    const ids = [...new Set(rows.map((row) => row.projectId))];
    const live = ids.length
      ? new Set(
          (
            await this.projects.findMany({
              where: { id: { inArray: ids } },
              columns: ["id"],
            })
          ).map((row) => row.id),
        )
      : new Set<number>();
    return rows
      .filter((row) => live.has(row.projectId))
      .map((row) => ({
        name: row.fullPath,
        projectId: row.projectId,
        capability: CODE_CAPABILITY,
      }));
  }

  /**
   * Runs, best effort, for each connection a release of its account ended,
   * once the release has committed: a forge removing what Lore wrote there
   * (GitLab's webhook). A revoke has wiped the account's secret by then, so
   * the listener is handed the account as it was before (#Q6439).
   */
  onReleased(listener: ReleasedConnectionListener): void {
    this.releasedListeners.push(listener);
  }

  /**
   * Disconnects the repositories reached through an account, in one project
   * or in all. `account` is the revoked account as it was before its secret
   * was wiped, for the listeners.
   */
  async release(
    accountId: string,
    reason: "unlent" | "revoked",
    options: { projectId?: number; account?: Account } = {},
  ): Promise<number> {
    const { projectId, account } = options;
    const rows = (await this.connected(accountId)).filter(
      (row) => projectId === undefined || row.projectId === projectId,
    );
    for (const row of rows) {
      await this.rows.updateById(row.id, {
        disconnectedAt: this.dateTime.nowISOString(),
        disconnectReason: reason,
      });
      if (row.installationId !== undefined) {
        this.tokens.forget(row.installationId);
      }
      await this.audits.github.logSuccess("disconnect", {
        ...this.audits.scope(row.projectId),
        severity: "warning",
        resourceType: "github-repository",
        resourceId: String(row.repositoryId),
        description: row.fullPath,
        metadata: { reason, provider: row.codeProvider },
      });
      // A listener calls the forge (GitLab's webhook), so it runs once the
      // caller's transaction has committed, never inside it (#Q6420).
      await this.database.afterCommit(async () => {
        for (const listener of this.releasedListeners) {
          try {
            await listener(row, account);
          } catch (error) {
            this.log.warn("a released connection's cleanup failed", {
              repository: row.fullPath,
              error,
            });
          }
        }
      });
    }
    return rows.length;
  }

  protected async connected(accountId: string): Promise<ProjectRepository[]> {
    return await this.rows.findMany({
      where: {
        codeAccountId: { eq: accountId },
        disconnectedAt: { isNull: true },
      },
      orderBy: [{ column: "fullPath", direction: "asc" }],
    });
  }
}

/**
 * What {@link CodeAccountUsage.onReleased} runs for one ended connection.
 * `account` comes with a revoke only: the account before its secret went.
 */
export type ReleasedConnectionListener = (
  row: ProjectRepository,
  account?: Account,
) => Promise<unknown>;
