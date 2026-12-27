import { $inject, Alepha } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, ForbiddenError } from "alepha/server";

import type { Account } from "../entities/accounts.ts";
import {
  type ProjectRepository,
  projectRepositories,
} from "../entities/projectRepositories.ts";
import { projects } from "../entities/projects.ts";
import type { CodeConnectBody } from "../schemas/codeConnectBodySchema.ts";
import type { CodeConnectResult } from "../schemas/codeConnectResultSchema.ts";
import { CODE_CAPABILITY } from "../schemas/codeProviderSchema.ts";
import { AccountService } from "./AccountService.ts";
import { CodeAccountUsage } from "./CodeAccountUsage.ts";
import type { CodeForgeRepository } from "./CodeForgeRegistry.ts";
import { GitLabClient } from "./GitLabClient.ts";
import { GitLabCodeAccounts } from "./GitLabCodeAccounts.ts";
import { GitLabCodeForgeProvider } from "./GitLabCodeForgeProvider.ts";
import { LoreAudits } from "./LoreAudits.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * Connecting a project to a GitLab repository (#Q4971, epic #E208), through
 * a `gitlab` code account the project holds, its own or lent.
 *
 * The account's token proves reach: only a project it can push to
 * (Developer or above) connects, and a repository belongs to one project,
 * as on GitHub. Connecting writes Lore's webhook on the project with a
 * fresh secret, routed by the connection's own `hookId`
 * (`/api/code/webhooks/gitlab/<hookId>`); Lore keeps the secret's SHA-256
 * only. A token that may not manage the project's hooks (a Developer's)
 * still connects: the answer then carries the URL and the secret, once, to
 * add the webhook by hand.
 */
export class GitLabRepositoryService {
  public static readonly WEBHOOK_PATH = "/api/code/webhooks/gitlab/";

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly rows = $repository(projectRepositories);
  protected readonly projects = $repository(projects);
  protected readonly accounts = $inject(AccountService);
  protected readonly forge = $inject(GitLabCodeForgeProvider);
  protected readonly gitlab = $inject(GitLabCodeAccounts);
  protected readonly client = $inject(GitLabClient);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly usage = $inject(CodeAccountUsage);
  protected readonly audits = $inject(LoreAudits);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly background = $inject(BackgroundTaskProvider);

  constructor() {
    this.repositories.onDisconnected((row) => this.removeHook(row));
    // In the background, as a disconnect's: an instance that answers nothing
    // must not hold the revoke, or the move, of an account for each repository
    // it connected (#Q6439). A warning, not an error: the token may have been
    // revoked at GitLab first.
    this.usage.onReleased(async (row, account) => {
      this.background.defer(async () => {
        try {
          await this.removeHook(row, account);
        } catch (error) {
          this.log.warn("a released repository keeps Lore's GitLab webhook", {
            repository: row.fullPath,
            error,
          });
        }
      });
    });
  }

  /**
   * The GitLab projects an account the project holds can push to.
   */
  async repositoriesOf(
    projectId: number,
    accountRef: string,
    search?: string,
  ): Promise<CodeForgeRepository[]> {
    const account = await this.usable(projectId, accountRef);
    return (
      await this.forge.listRepositories(account, {
        ...(search ? { search } : {}),
        limit: 200,
      })
    ).filter((repo) => repo.push);
  }

  async connect(
    projectId: number,
    user: UserAccountToken,
    body: CodeConnectBody,
  ): Promise<CodeConnectResult> {
    if (!body.account) {
      throw new BadRequestError("Name the GitLab account");
    }
    const account = await this.usable(projectId, body.account);
    const base = this.publicUrl();
    const repository = await this.forge.getRepository(account, {
      ...(body.repositoryId !== undefined ? { id: body.repositoryId } : {}),
      ...(body.fullPath ? { fullPath: body.fullPath } : {}),
    });
    if (!repository.push) {
      throw new ForbiddenError(
        `The account "${account.name}" cannot push to ${repository.fullPath}: a Developer role or above is needed`,
      );
    }
    const baseUrl = this.gitlab.baseUrlOf(account);
    const key = {
      codeProvider: "gitlab" as const,
      baseUrl,
      repositoryId: repository.id,
    };
    const holders = await this.rows.findMany({
      where: this.repositories.keyWhere(key),
    });
    if (
      holders.some((row) => row.projectId !== projectId && !row.disconnectedAt)
    ) {
      throw new ConflictError(
        `${repository.fullPath} is already connected to another Lore project: a repository belongs to one project, so a webhook never has to guess which project a #Q reference means. Disconnect it there first.`,
      );
    }
    await this.repositories.makeWay(projectId, key);
    const hookId = crypto.randomUUID();
    const secret = this.secret();
    let row: ProjectRepository;
    try {
      row = await this.rows.create({
        id: crypto.randomUUID(),
        projectId,
        codeAccountId: account.id,
        codeProvider: "gitlab",
        baseUrl,
        repositoryId: repository.id,
        owner: repository.owner,
        name: repository.name,
        fullPath: repository.fullPath,
        defaultBranch: repository.defaultBranch,
        connectedBy: user.id,
        connectedAt: this.dateTime.nowISOString(),
        hookId,
        webhookSecretHash: await GitLabCodeForgeProvider.hash(secret),
      });
    } catch {
      throw new ConflictError(
        `${repository.fullPath} was just connected to another Lore project`,
      );
    }
    await this.projects.updateById(projectId, {
      repositoryUrl: `${baseUrl}/${repository.fullPath}`,
      repositoryProvider: "gitlab",
    });
    const url = `${base}${GitLabRepositoryService.WEBHOOK_PATH}${hookId}`;
    let installed = true;
    try {
      await this.client.createHook(
        baseUrl,
        await this.forge.tokenOf(account),
        repository.id,
        { url, secret },
      );
    } catch {
      installed = false;
    }
    await this.audits.github.logSuccess("connect", {
      ...this.audits.actor(user),
      ...this.audits.scope(projectId),
      resourceType: "gitlab-repository",
      resourceId: String(repository.id),
      description: repository.fullPath,
      metadata: { baseUrl, webhook: installed ? "installed" : "by hand" },
    });
    return {
      connection: await this.repositories.resource(row),
      webhook: installed
        ? { url, installed: true }
        : { url, installed: false, secret },
    };
  }

  /**
   * Removes Lore's webhook from a GitLab project a connection ends on, best
   * effort: the one whose URL carries the connection's `hookId`. A revoked
   * account's stored row holds no token any more: `revoked` is the row as it
   * was before (#Q6439).
   */
  async removeHook(row: ProjectRepository, revoked?: Account): Promise<void> {
    if (row.codeProvider !== "gitlab" || !row.hookId || !row.codeAccountId) {
      return;
    }
    // Lore's own hook comes off whatever the project may still use: an
    // unlent or revoked account's token removes it too.
    const account = revoked ?? (await this.accounts.get(row.codeAccountId));
    const token = await this.forge.tokenOf(account);
    const hooks = await this.client.listHooks(
      row.baseUrl,
      token,
      row.repositoryId,
    );
    for (const hook of hooks) {
      if (
        hook.url.endsWith(
          `${GitLabRepositoryService.WEBHOOK_PATH}${row.hookId}`,
        )
      ) {
        await this.client.deleteHook(
          row.baseUrl,
          token,
          row.repositoryId,
          hook.id,
        );
      }
    }
  }

  /**
   * A GitLab account this project may use for `code` now, or the refusal.
   */
  protected async usable(projectId: number, ref: string): Promise<Account> {
    const { account } = await this.accounts.find(projectId, ref);
    if (account.provider !== GitLabCodeAccounts.PROVIDER) {
      throw new BadRequestError(
        `"${account.name}" is a ${account.provider} account: a GitLab repository connects through a GitLab account`,
      );
    }
    const refusal = await this.accounts.refusalFor(
      projectId,
      { id: account.id, name: account.name },
      CODE_CAPABILITY,
    );
    if (refusal) throw new ForbiddenError(refusal);
    return account;
  }

  protected publicUrl(): string {
    const base = String(this.alepha.env.PUBLIC_URL ?? "").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(base)) {
      throw new BadRequestError(
        "Set PUBLIC_URL to this instance's public address first: GitLab posts its webhooks there.",
      );
    }
    return base;
  }

  protected secret(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return [...bytes].map((it) => it.toString(16).padStart(2, "0")).join("");
  }
}
