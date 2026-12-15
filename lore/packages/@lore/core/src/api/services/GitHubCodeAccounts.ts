import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { type Account, accounts } from "../entities/accounts.ts";
import { CODE_CAPABILITY } from "../schemas/codeProviderSchema.ts";
import type { GitHubConnectCallbackResult } from "../schemas/githubConnectCallbackResultSchema.ts";
import type { GitHubInstallLink } from "../schemas/githubInstallLinkSchema.ts";
import {
  type AccountVerification,
  type AccountVerifyInput,
  AccountProviderRegistry,
} from "./AccountProviderRegistry.ts";
import { AccountService } from "./AccountService.ts";
import { GitHubAppService } from "./GitHubAppService.ts";
import { GitHubClient } from "./GitHubClient.ts";
import { GitHubCodeAccountBackfill } from "./GitHubCodeAccountBackfill.ts";
import { GitHubStateService } from "./GitHubStateService.ts";

/**
 * GitHub as a code account (#Q4970, epic #E208): one account per GitHub App
 * installation, provider `github`, capability `code`, holding no secret.
 * Its config names the installation (`installationId`, and the GitHub
 * account it is installed on, `accountLogin`); every token is minted from
 * the instance's App key, one hour and one repository at a time.
 *
 * ## Created on a proof only
 *
 * A body naming an `installationId` proves nothing: anybody could name
 * another tenant's installation and borrow its repositories. So a plain
 * create is refused (`createdThrough`), and the installation id never
 * changes once written (`lockedConfig`). An account is created by:
 *
 * - {@link completeInstall}, GitHub's return through a signed
 *   `account-install` state, after the member's user token lists the
 *   installation's repositories (`GET /user/installations/:id/repositories`);
 * - {@link accountFor} with `proven`, from a repository connect that made
 *   the same proof (`ProjectRepositoryService.attach`);
 * - the backfill of the connections made before accounts (#Q4970).
 *
 * Lending one lends every repository the installation holds, not one: the
 * borrower can connect any of them.
 */
export class GitHubCodeAccounts {
  public static readonly PROVIDER = "github";

  /**
   * What creating one through an install takes in the project.
   */
  public static readonly PERMISSION = "account:manage";

  /**
   * How many installations an authorization return reads, at most.
   */
  public static readonly MAX_INSTALLATIONS = 20;

  protected readonly registry = $inject(AccountProviderRegistry);
  protected readonly service = $inject(AccountService);
  protected readonly rows = $repository(accounts);
  protected readonly apps = $inject(GitHubAppService);
  protected readonly client = $inject(GitHubClient);
  protected readonly states = $inject(GitHubStateService);
  protected readonly backfill = $inject(GitHubCodeAccountBackfill);

  constructor() {
    this.registry.register({
      id: GitHubCodeAccounts.PROVIDER,
      label: "GitHub",
      capabilities: [CODE_CAPABILITY],
      secret: "none",
      config: (config) => this.configOf(config),
      fixedConfig: ["installationId"],
      lockedConfig: ["installationId"],
      createdThrough:
        "A GitHub account is created by installing the GitHub App from Lore, which proves you reach the installation: it is never created from an installation id",
      verify: (input) => this.verify(input),
    });
  }

  /**
   * A GitHub account's config: a positive integer `installationId`, and the
   * login it is installed on when known.
   */
  public configOf(config: Record<string, unknown>): Record<string, unknown> {
    const installationId = Number(config.installationId);
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new BadRequestError(
        "A GitHub account names its App installation (installationId)",
      );
    }
    const login =
      typeof config.accountLogin === "string"
        ? config.accountLogin.trim().slice(0, 100)
        : "";
    return { installationId, ...(login ? { accountLogin: login } : {}) };
  }

  /**
   * Asks GitHub, as the App, whether the installation is still there and
   * not suspended.
   */
  public async verify(input: AccountVerifyInput): Promise<AccountVerification> {
    if (!(await this.apps.credentials())) {
      return {
        status: "inconclusive",
        message: "This instance has no GitHub App",
      };
    }
    try {
      const found = await this.client.getInstallation(
        Number(input.config.installationId),
      );
      if (found.suspended) {
        return { status: "invalid", message: "The installation is suspended" };
      }
      return {
        status: "active",
        ...(found.account ? { config: { accountLogin: found.account } } : {}),
      };
    } catch (error) {
      return {
        status: "invalid",
        message:
          error instanceof Error
            ? error.message.slice(0, 500)
            : "The installation is gone",
      };
    }
  }

  /**
   * The installation id a GitHub account names.
   */
  public installationOf(account: Account): number {
    return Number(account.config.installationId);
  }

  /**
   * The project's usable GitHub account for an installation, its own or
   * lent; else, when the caller proved reach to the installation, a new one
   * homed here; else the refusal saying how to get one.
   */
  public async accountFor(input: {
    projectId: number;
    installationId: number;
    user: UserAccountToken;
    proven: boolean;
    accountLogin?: string;
  }): Promise<Account> {
    const held = await this.heldFor(input.projectId, input.installationId);
    if (held) return held;
    if (!input.proven) {
      throw new ForbiddenError(
        "This project holds no GitHub account for that installation: install the GitHub App from the project's settings in a browser, which proves you reach it, or have its owner lend it here",
      );
    }
    const created = await this.service.create(
      input.projectId,
      {
        name: await GitHubCodeAccounts.freeName(
          this.rows,
          input.projectId,
          input.accountLogin ?? String(input.installationId),
        ),
        provider: GitHubCodeAccounts.PROVIDER,
        capabilities: [CODE_CAPABILITY],
        config: {
          installationId: input.installationId,
          ...(input.accountLogin ? { accountLogin: input.accountLogin } : {}),
        },
      },
      input.user,
      { proven: true },
    );
    return await this.service.get(created.id);
  }

  /**
   * The project's usable GitHub account for an installation, or undefined.
   */
  public async heldFor(
    projectId: number,
    installationId: number,
  ): Promise<Account | undefined> {
    // A connection made before code accounts gets its account first, so a
    // project lent one by the backfill finds it here.
    await this.backfill.ensure();
    const usable = await this.service.usable(projectId, CODE_CAPABILITY);
    return usable.find(
      ({ account }) =>
        account.provider === GitHubCodeAccounts.PROVIDER &&
        this.installationOf(account) === installationId,
    )?.account;
  }

  /**
   * The install and authorization pages that create GitHub accounts in a
   * project: the same pages as a repository connect, under a state of its
   * own purpose, so GitHub's return creates accounts and connects nothing.
   */
  public async installLink(
    projectId: number,
    userId: string,
  ): Promise<GitHubInstallLink> {
    const app = await this.apps.require();
    const state = await this.states.issue({
      purpose: "account-install",
      userId,
      projectId,
    });
    return {
      url: `${this.apps.installUrl(app.slug)}?state=${encodeURIComponent(state)}`,
      authorizeUrl: this.apps.authorizeUrl(app.clientId, state),
    };
  }

  /**
   * GitHub's return under an `account-install` state, already claimed: an
   * account for the installation it names, or for every installation the
   * member reaches when it names none (the authorization page's return).
   * An installation is proven by the member's user token listing at least
   * one of its repositories they can push to.
   */
  public async completeInstall(
    user: UserAccountToken,
    input: {
      projectId: number;
      projectSlug: string;
      code?: string;
      installationId?: number;
      setupAction?: string;
    },
  ): Promise<GitHubConnectCallbackResult> {
    const base = { projectId: input.projectId, projectSlug: input.projectSlug };
    if (input.setupAction === "request") {
      return { outcome: "requested", ...base };
    }
    if (!input.code) {
      throw new BadRequestError(
        "GitHub sent no authorization code: install again from Lore",
      );
    }
    const userToken = (await this.client.exchangeUserCode(input.code)).token;
    const candidates = input.installationId
      ? [input.installationId]
      : await this.client.listUserInstallations(
          userToken,
          GitHubCodeAccounts.MAX_INSTALLATIONS,
        );
    const made: NonNullable<GitHubConnectCallbackResult["accounts"]> = [];
    for (const installationId of candidates) {
      const repos = await this.client.listUserInstallationRepositories(
        userToken,
        installationId,
        100,
      );
      if (!repos.some((repo) => repo.push === true)) continue;
      const account = await this.accountFor({
        projectId: input.projectId,
        installationId,
        user,
        proven: true,
        ...(repos[0]?.owner ? { accountLogin: repos[0].owner } : {}),
      });
      made.push({ id: account.id, name: account.name, installationId });
    }
    if (made.length === 0) {
      throw new ForbiddenError(
        "Your GitHub account can push to no repository of that installation",
      );
    }
    return { outcome: "account", accounts: made, ...base };
  }

  /**
   * `github-<login>`, or with a number after it when the project holds that
   * name already.
   */
  public static async freeName(
    rows: { findMany: (query: any) => Promise<Array<{ name: string }>> },
    projectId: number,
    login: string,
  ): Promise<string> {
    const stem = `github-${login.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`
      .replace(/-+$/, "")
      .slice(0, 56);
    const taken = new Set(
      (
        await rows.findMany({
          where: { projectId: { eq: projectId } },
          columns: ["name"],
        })
      ).map((row) => row.name),
    );
    if (!taken.has(stem)) return stem;
    for (let n = 2; ; n += 1) {
      if (!taken.has(`${stem}-${n}`)) return `${stem}-${n}`;
    }
  }
}
