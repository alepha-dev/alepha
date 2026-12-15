import { $inject } from "alepha";
import {
  BadRequestError,
  ForbiddenError,
  ServiceUnavailableError,
} from "alepha/server";

import type { Account } from "../entities/accounts.ts";
import {
  CODE_CAPABILITY,
  GITLAB_BASE_URL,
} from "../schemas/codeProviderSchema.ts";
import {
  type AccountVerification,
  type AccountVerifyInput,
  AccountProviderRegistry,
} from "./AccountProviderRegistry.ts";
import { GitLabAddressPolicy } from "./GitLabAddressPolicy.ts";
import { GitLabClient } from "./GitLabClient.ts";

/**
 * GitLab as a code account (#Q4971, epic #E208): an access token on
 * gitlab.com or a self-hosted GitLab, provider `gitlab`, capability `code`.
 *
 * - **config**: `baseUrl` (the instance, `https://gitlab.com` by default; an
 *   https address, which may carry a path for a GitLab served under one),
 *   `namespace` (the group or project the token is for, informative) and
 *   `tokenScope` (`project`, `group` or `personal`, what kind of token it
 *   is). `baseUrl` never changes while the account is used.
 * - **secret**: the token, sealed. A project access token is the one to
 *   use: GitLab cannot narrow a token per repository, so a group or a
 *   personal token lent to a project hands its jobs every project the token
 *   reaches.
 * - **verify**: `GET /api/v4/personal_access_tokens/self` (project, group
 *   and personal tokens alike, GitLab 15.5 and later) checks the token is
 *   active, holds `api`, and reads its expiry. An older GitLab answers 404 there: `GET /api/v4/user`
 *   then proves the token signs in, and the account says its scopes are
 *   unverified.
 */
export class GitLabCodeAccounts {
  public static readonly PROVIDER = "gitlab";

  public static readonly TOKEN_SCOPES = ["project", "group", "personal"];

  /**
   * What the account says after a verification GitLab could not answer for
   * scopes.
   */
  public static readonly UNVERIFIED = "scopes unverified (GitLab < 15.5)";

  protected readonly registry = $inject(AccountProviderRegistry);
  protected readonly client = $inject(GitLabClient);
  protected readonly addresses = $inject(GitLabAddressPolicy);

  constructor() {
    this.registry.register({
      id: GitLabCodeAccounts.PROVIDER,
      label: "GitLab",
      capabilities: [CODE_CAPABILITY],
      secret: "required",
      config: (config) => this.configOf(config),
      // Never changes: verifying again would send the sealed token to the
      // new address, whoever typed it.
      fixedConfig: ["baseUrl"],
      lockedConfig: ["baseUrl"],
      checkConfig: (config) =>
        this.addresses.assert(this.baseUrlOf({ config })),
      verify: (input) => this.verify(input),
    });
  }

  /**
   * A GitLab instance's address, normalized: https only, no credentials,
   * query or fragment, no trailing slash. Absent, gitlab.com.
   */
  public static baseUrlOf(raw: unknown): string {
    if (raw === undefined || raw === null || raw === "") return GITLAB_BASE_URL;
    let url: URL;
    try {
      if (typeof raw !== "string") throw new TypeError("not a string");
      url = new URL(raw.trim());
    } catch {
      throw new BadRequestError(
        "A GitLab account's baseUrl is the instance's address, like https://gitlab.example.com",
      );
    }
    if (url.protocol !== "https:") {
      throw new BadRequestError("A GitLab instance is reached over https");
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new BadRequestError(
        "A GitLab account's baseUrl carries no credentials, query or fragment",
      );
    }
    const normalized = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    if (normalized.length > 255) {
      throw new BadRequestError(
        "A GitLab instance's address is 255 characters at most",
      );
    }
    return normalized;
  }

  public configOf(config: Record<string, unknown>): Record<string, unknown> {
    const baseUrl = GitLabCodeAccounts.baseUrlOf(config.baseUrl);
    const namespace =
      typeof config.namespace === "string"
        ? config.namespace
            .trim()
            .replace(/^\/+|\/+$/g, "")
            .slice(0, 500)
        : "";
    const scope =
      typeof config.tokenScope === "string" ? config.tokenScope.trim() : "";
    if (scope && !GitLabCodeAccounts.TOKEN_SCOPES.includes(scope)) {
      throw new BadRequestError(
        `A GitLab token is a ${GitLabCodeAccounts.TOKEN_SCOPES.join(", ")} token, not ${scope}`,
      );
    }
    return {
      ...config,
      baseUrl,
      ...(namespace ? { namespace } : { namespace: undefined }),
      ...(scope ? { tokenScope: scope } : { tokenScope: undefined }),
    };
  }

  public baseUrlOf(account: Pick<Account, "config">): string {
    return GitLabCodeAccounts.baseUrlOf(account.config.baseUrl);
  }

  public async verify(input: AccountVerifyInput): Promise<AccountVerification> {
    if (!input.secret) {
      return { status: "invalid", message: "This account holds no token" };
    }
    const baseUrl = GitLabCodeAccounts.baseUrlOf(input.config.baseUrl);
    // An address that resolves to a private one since it was saved.
    const refused = await this.addresses.refusal(baseUrl);
    if (refused) return { status: "invalid", message: refused };
    try {
      const user = await this.client.currentUser(baseUrl, input.secret);
      const self = await this.client.tokenSelf(baseUrl, input.secret);
      const identity = { username: user.username, userId: user.id };
      if (!self) {
        return {
          status: "active",
          message: GitLabCodeAccounts.UNVERIFIED,
          config: identity,
        };
      }
      const expiresAt = self.expiresAt
        ? new Date(
            /^\d{4}-\d{2}-\d{2}$/.test(self.expiresAt)
              ? `${self.expiresAt}T00:00:00.000Z`
              : self.expiresAt,
          ).toISOString()
        : undefined;
      const scopes = self.scopes;
      // Git over https alone (read_repository and write_repository) cannot
      // list projects, read members or write hooks: the REST API needs api.
      const enough = scopes.includes("api");
      if (!self.active) {
        return {
          status: "invalid",
          message: "GitLab says the token is revoked",
        };
      }
      if (!enough) {
        return {
          status: "invalid",
          message: `The token's scopes (${scopes.join(", ") || "none"}) lack api`,
          config: { ...identity, scopes },
          ...(expiresAt ? { expiresAt } : {}),
        };
      }
      return {
        status: "active",
        config: { ...identity, scopes },
        ...(expiresAt ? { expiresAt } : {}),
      };
    } catch (error) {
      if (error instanceof ForbiddenError) {
        return { status: "invalid", message: "GitLab refused the token" };
      }
      if (error instanceof ServiceUnavailableError) {
        return { status: "inconclusive", message: error.message };
      }
      return {
        status: "inconclusive",
        message:
          error instanceof Error ? error.message.slice(0, 300) : String(error),
      };
    }
  }
}
