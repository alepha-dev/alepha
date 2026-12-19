import { $inject, Alepha } from "alepha";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import type { Account } from "../entities/accounts.ts";
import type { CodeConnectBody } from "../schemas/codeConnectBodySchema.ts";
import type { CodeConnectResult } from "../schemas/codeConnectResultSchema.ts";
import {
  CODE_CAPABILITY,
  type CodeProvider,
} from "../schemas/codeProviderSchema.ts";
import type { CodeRepository } from "../schemas/codeRepositorySchema.ts";
import { AccountService } from "./AccountService.ts";
import { CodeForgeRegistry } from "./CodeForgeRegistry.ts";
import { GitHubCodeAccounts } from "./GitHubCodeAccounts.ts";
import { GitHubCodeForgeProvider } from "./GitHubCodeForgeProvider.ts";
import { GitLabCodeAccounts } from "./GitLabCodeAccounts.ts";
import { GitLabRepositoryService } from "./GitLabRepositoryService.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * A project's repository through any code account it holds (#Q4972, epic
 * #E208): what `lore repo`, the `repo_*` tools and the settings picker
 * call. It names the account, and the forge follows from its provider:
 * a GitHub account connects through the App's installation, a GitLab one
 * writes its own webhook.
 */
export class CodeRepositoryService {
  protected readonly alepha = $inject(Alepha);
  protected readonly accounts = $inject(AccountService);
  protected readonly forges = $inject(CodeForgeRegistry);
  protected readonly github = $inject(GitHubCodeForgeProvider);
  protected readonly githubAccounts = $inject(GitHubCodeAccounts);
  protected readonly gitlab = $inject(GitLabRepositoryService);
  protected readonly repositories = $inject(ProjectRepositoryService);

  /**
   * The repositories a code account (or an account-less forge such as Lore
   * Git) reaches for this project, those it may push to only.
   */
  async repositoriesOf(
    projectId: number,
    ref: string | undefined,
    search?: string,
    options: { provider?: CodeProvider; baseUrl?: string } = {},
  ): Promise<CodeRepository[]> {
    if (options.provider) {
      const forge = this.forges.require(options.provider);
      if (forge.requiresAccount === false) {
        if (!forge.listProjectRepositories) {
          throw new BadRequestError(
            `${forge.label} does not support listing project repositories`,
          );
        }
        return (
          await forge.listProjectRepositories(projectId, {
            ...(search ? { search } : {}),
            limit: 200,
            baseUrl: options.baseUrl,
          })
        ).filter((repo) => repo.push);
      }
    }
    if (!ref) {
      throw new BadRequestError(
        'Name a code account, or pass provider "lore" for Lore-hosted repositories',
      );
    }
    const account = await this.usable(projectId, ref);
    if (account.provider === GitLabCodeAccounts.PROVIDER) {
      return await this.gitlab.repositoriesOf(projectId, ref, search);
    }
    return (
      await this.github.listRepositories(account, {
        ...(search ? { search } : {}),
        limit: 200,
      })
    ).filter((repo) => repo.push);
  }

  async connect(
    projectId: number,
    user: UserAccountToken,
    body: CodeConnectBody,
    options: { baseUrl?: string } = {},
  ): Promise<CodeConnectResult> {
    if (body.provider) {
      const forge = this.forges.require(body.provider);
      if (forge.requiresAccount === false) {
        if (!forge.getProjectRepository) {
          throw new BadRequestError(
            `${forge.label} does not support account-less repository connections`,
          );
        }
        const origin = (
          String(this.alepha.env.PUBLIC_URL ?? "") ||
          options.baseUrl ||
          ""
        ).replace(/\/+$/, "");
        const repository = await forge.getProjectRepository(
          projectId,
          {
            ...(body.repositoryId !== undefined
              ? { id: body.repositoryId }
              : {}),
            ...(body.fullPath ? { fullPath: body.fullPath } : {}),
          },
          { baseUrl: origin },
        );
        const resolvedOrigin = (
          origin || new URL(repository.webUrl).origin
        ).replace(/\/+$/, "");
        const cloneUrl =
          forge.id === "lore"
            ? `${resolvedOrigin}/${repository.owner}.git`
            : `${resolvedOrigin}/${repository.owner}/${repository.name}.git`;
        const connection = await this.repositories.connectAccountless({
          projectId,
          user,
          provider: forge.id,
          baseUrl: resolvedOrigin,
          repository,
          cloneUrl,
        });
        return { connection };
      }
    }
    if (body.repositoryId === undefined && !body.fullPath) {
      throw new BadRequestError(
        "Name the repository: repositoryId or fullPath",
      );
    }
    if (!body.account) {
      throw new BadRequestError(
        'Name a code account, or pass provider "lore" for Lore-hosted repositories',
      );
    }
    const account = await this.usable(projectId, body.account);
    if (account.provider === GitLabCodeAccounts.PROVIDER) {
      return await this.gitlab.connect(projectId, user, body);
    }
    const repository = await this.github.getRepository(account, {
      ...(body.repositoryId !== undefined ? { id: body.repositoryId } : {}),
      ...(body.fullPath ? { fullPath: body.fullPath } : {}),
    });
    const connection = await this.repositories.connect(projectId, user, {
      installationId: this.githubAccounts.installationOf(account),
      repositoryId: repository.id,
    });
    return { connection };
  }

  protected async usable(projectId: number, ref: string): Promise<Account> {
    const { account } = await this.accounts.find(projectId, ref);
    if (
      account.provider !== GitLabCodeAccounts.PROVIDER &&
      account.provider !== GitHubCodeAccounts.PROVIDER
    ) {
      throw new BadRequestError(
        `"${account.name}" is a ${account.provider} account: a repository connects through a GitHub or GitLab account`,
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
}
