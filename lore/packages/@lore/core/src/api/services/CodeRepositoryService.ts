import { $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServerProvider,
} from "alepha/server";

import type { Account } from "../entities/accounts.ts";
import { hostJobs } from "../entities/hostJobs.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import type { CodeConnectBody } from "../schemas/codeConnectBodySchema.ts";
import type { CodeConnectResult } from "../schemas/codeConnectResultSchema.ts";
import {
  CODE_CAPABILITY,
  type CodeProvider,
} from "../schemas/codeProviderSchema.ts";
import type { CodeRepository } from "../schemas/codeRepositorySchema.ts";
import type { ProjectGitHubConnection } from "../schemas/projectGitHubConnectionSchema.ts";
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
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly server = $inject(ServerProvider);
  protected readonly jobs = $repository(hostJobs);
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
        if (forge.id === "lore") {
          // Build connects the project's Lore repository on its own
          // (#Q5850): this stays for the scripts that still call it.
          const live = await this.repositories.connectionOf(projectId);
          if (live?.codeProvider === "lore") {
            return {
              connection: await this.repositories.resource(live),
              alreadyConnected: true,
            };
          }
          if (live) {
            throw new BadRequestError(
              `The project is connected to ${live.fullPath} on ${this.forges.get(live.codeProvider)?.label ?? live.codeProvider}: Move to Lore switches it (lore repo move-to-lore)`,
            );
          }
        }
        const connection = await this.connectAccountless(projectId, forge.id, {
          user,
          ref: {
            ...(body.repositoryId !== undefined
              ? { id: body.repositoryId }
              : {}),
            ...(body.fullPath ? { fullPath: body.fullPath } : {}),
          },
          ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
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

  /**
   * Connects the project's Lore repository when Build is on and the project
   * has no live connection (#Q5850): what turning Build on does, and the
   * backfill for the projects that had it on before. Idempotent: a project
   * connected anywhere, to its Lore repository or to an external forge, is
   * left as it is. Answers whether it connected.
   */
  async ensureLoreConnection(
    projectId: number,
    userId?: string,
  ): Promise<boolean> {
    const forge = this.forges.get("lore");
    if (!forge?.getProjectRepository) return false;
    if (await this.repositories.connectionOf(projectId)) return false;
    try {
      await this.connectAccountless(projectId, "lore", {
        system: userId ? { userId } : {},
        ref: {},
      });
      return true;
    } catch (error) {
      // No repository yet (Build off, or its creation failed), or connected
      // meanwhile by somebody else: nothing to do.
      if (error instanceof NotFoundError || error instanceof ConflictError) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Move to Lore (#Q5850): switches a project connected to GitHub or
   * GitLab to its own Lore repository. Refused while an agent job of the
   * project is queued or running, and while the Lore repository's default
   * branch does not hold the external default branch's tip: the code is
   * imported first, from a checkout, with `lore code import`. The external
   * row is replaced (`makeWay`), and its disconnect listeners run as usual.
   */
  async moveToLore(
    projectId: number,
    user: UserAccountToken,
    options: { baseUrl?: string } = {},
  ): Promise<CodeConnectResult> {
    const forge = this.forges.get("lore");
    if (!forge?.getProjectRepository || !forge.holdsCommit) {
      throw new BadRequestError("This instance does not host repositories");
    }
    const live = await this.repositories.connectionOf(projectId);
    if (live?.codeProvider === "lore") {
      return {
        connection: await this.repositories.resource(live),
        alreadyConnected: true,
      };
    }
    const busy = await this.jobs.findOne({
      where: {
        projectId: { eq: projectId },
        kind: { eq: "agent" },
        status: { inArray: ["queued", "running"] },
      },
    });
    if (busy) {
      throw new ConflictError(
        "An agent job of this project is queued or running: move to Lore once it ends",
      );
    }
    if (live) {
      await this.assertImported(projectId, live);
    }
    const connection = await this.connectAccountless(projectId, "lore", {
      user,
      ref: {},
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    });
    return { connection };
  }

  /**
   * Refuses a move while the Lore repository lacks the external default
   * branch's tip, naming the command that imports it.
   */
  protected async assertImported(
    projectId: number,
    live: ProjectRepository,
  ): Promise<void> {
    const external = this.forges.get(live.codeProvider);
    const lore = this.forges.require("lore");
    if (!external?.branchHead) {
      throw new BadRequestError(
        `Lore cannot read ${live.fullPath}'s default branch on ${external?.label ?? live.codeProvider}`,
      );
    }
    const tip = await external.branchHead(live, live.defaultBranch);
    if (!tip) {
      throw new BadRequestError(
        `${live.fullPath} has no branch ${live.defaultBranch} to compare with`,
      );
    }
    if (!(await lore.holdsCommit?.(projectId, tip))) {
      throw new ConflictError(
        `The Lore repository does not hold ${live.fullPath}'s ${live.defaultBranch} (${tip.slice(0, 12)}) yet: run lore code import from an up-to-date checkout, then move again`,
      );
    }
  }

  /**
   * Connects the project's repository on an account-less forge (Lore Git):
   * as a member (`user`), or as Lore itself (`system`).
   */
  protected async connectAccountless(
    projectId: number,
    provider: CodeProvider,
    input: {
      user?: UserAccountToken;
      system?: { userId?: string };
      ref: { id?: number; fullPath?: string };
      baseUrl?: string;
    },
  ): Promise<ProjectGitHubConnection> {
    const forge = this.forges.require(provider);
    if (!forge.getProjectRepository) {
      throw new BadRequestError(
        `${forge.label} does not support account-less repository connections`,
      );
    }
    const origin = this.originOf(input.baseUrl);
    const repository = await forge.getProjectRepository(projectId, input.ref, {
      baseUrl: origin,
    });
    const resolvedOrigin = (
      origin || new URL(repository.webUrl).origin
    ).replace(/\/+$/, "");
    const cloneUrl =
      forge.id === "lore"
        ? `${resolvedOrigin}/${repository.owner}.git`
        : `${resolvedOrigin}/${repository.owner}/${repository.name}.git`;
    return await this.repositories.connectAccountless(
      {
        projectId,
        ...(input.user ? { user: input.user } : {}),
        provider: forge.id,
        baseUrl: resolvedOrigin,
        repository,
        cloneUrl,
      },
      input.system ? { system: input.system } : {},
    );
  }

  /**
   * Lore's public origin: `PUBLIC_URL`, else the request's, else the
   * address the server listens on (a write made with no request: Build's
   * hook, the backfill).
   */
  protected originOf(baseUrl?: string): string {
    const configured = String(this.alepha.env.PUBLIC_URL ?? "");
    if (configured) return configured.replace(/\/+$/, "");
    if (baseUrl) return baseUrl.replace(/\/+$/, "");
    const listening = this.server.hostname;
    return /^https?:\/\//.test(listening) ? listening.replace(/\/+$/, "") : "";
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
