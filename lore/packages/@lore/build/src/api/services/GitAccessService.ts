import { JobKeyService, ProjectSecurityService } from "@lore/core/api";
import { hostJobs } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";

import type { GitService } from "../backends/GitBackend.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";
import { LoreGitTokenService } from "./LoreGitTokenService.ts";

/**
 * Authorization for git smart HTTP (`info/refs`, `git-upload-pack`,
 * `git-receive-pack`) (#Q3932, #Q5377).
 *
 * git sends HTTP Basic, and Lore's security resolvers read `Authorization:
 * Bearer`, so the Basic password is forwarded as a bearer token (API key or
 * OAuth access token from `lore git-credential`).
 *
 * Evaluation order:
 * 1. Missing or invalid credentials → 401 (`WWW-Authenticate: Basic`).
 * 2. Unknown project or non-member → 404 (never 403).
 * 3. Member missing `code:read` / `code:write` in token scope or rank → 403.
 * 4. `build` capability off → 404 on read, 400 on write.
 * 5. Unknown repository, MCP-only job key (`ak_lorejob_`) or run key
 *    (`ak_lorerun_`) → 404.
 */
export class GitAccessService {
  protected readonly security = $inject(SecurityProvider);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly gitTokens = $inject(LoreGitTokenService);
  protected readonly hostJobs = $repository(hostJobs);

  public async authorize(input: {
    authorization?: string;
    url: URL;
    projectSlug: string;
    legacyRepoSlug?: string;
    service: GitService;
  }): Promise<GitAccessDecision> {
    const secret = this.passwordOf(input.authorization);
    if (!secret) {
      return {
        allowed: false,
        status: 401,
        message: "Authentication required",
      };
    }

    if (secret.startsWith(LoreGitTokenService.PREFIX)) {
      return this.authorizeJobToken(secret, input);
    }

    const user = await this.security
      .resolveUserFromServerRequest({
        url: input.url,
        headers: { authorization: `Bearer ${secret}` },
      })
      .catch(() => undefined);
    if (!user) {
      return {
        allowed: false,
        status: 401,
        message:
          "Invalid credentials: use a Lore API key or `lore git-credential`",
      };
    }

    const notFound: GitAccessDecision = {
      allowed: false,
      status: 404,
      message: "Repository not found",
    };

    // A job key (`ak_lorejob_`) reaches Lore's MCP only, and a run key
    // (`ak_lorerun_`, #Q5852, a `job_keys` row too) its project's API: git
    // smart HTTP refuses both.
    if (await this.jobKeys.scopeOf(user)) {
      return notFound;
    }

    const project = await this.projectSecurity.projects.findOne({
      where: { slug: { eq: input.projectSlug } },
    });
    if (!project) return notFound;

    const permissions = await this.projectSecurity.permissionsIn(
      project.id,
      user.id,
    );
    if (permissions === undefined) return notFound;

    const write = input.service === "git-receive-pack";
    const permission = write ? "code:write" : "code:read";
    const scoped = this.security.checkUserPermission(user, permission);
    const ranked = await this.projectSecurity.holds(
      project.id,
      user.id,
      permission,
    );
    if (!scoped.isAuthorized || !ranked) {
      return {
        allowed: false,
        status: 403,
        message: `${write ? "Pushing" : "Cloning"} needs ${permission}`,
      };
    }

    const buildEnabled = await this.projectSecurity.hasCapabilityOrRefresh(
      project.id,
      "build",
    );
    if (!buildEnabled) {
      return write
        ? {
            allowed: false,
            status: 400,
            message:
              "Cannot push: this project does not have Build enabled. Turn it on in Settings.",
          }
        : notFound;
    }

    const row = await this.repositories.findByProject(project.id);
    if (
      !row ||
      (input.legacyRepoSlug &&
        input.legacyRepoSlug !== input.projectSlug &&
        input.legacyRepoSlug !== row.slug)
    ) {
      return notFound;
    }

    return { allowed: true, repository: row, user, viaJobToken: false };
  }

  /**
   * Authorize a Bay agent job's HMAC-signed `lgt_` git-only token (#Q5378):
   * checks HMAC, expiry, repo/project scope, read/write mode, `build`
   * capability, and that the referenced `HostJob` is still `running`.
   */
  protected async authorizeJobToken(
    secret: string,
    input: {
      projectSlug: string;
      legacyRepoSlug?: string;
      service: GitService;
    },
  ): Promise<GitAccessDecision> {
    const payload = this.gitTokens.verify(secret);
    if (!payload) {
      return {
        allowed: false,
        status: 401,
        message: "Invalid or expired job git token",
      };
    }

    const notFound: GitAccessDecision = {
      allowed: false,
      status: 404,
      message: "Repository not found",
    };

    const project = await this.projectSecurity.projects.findOne({
      where: { slug: { eq: input.projectSlug } },
    });
    if (!project || project.id !== payload.projectId) {
      return notFound;
    }

    const write = input.service === "git-receive-pack";
    const buildEnabled = await this.projectSecurity.hasCapabilityOrRefresh(
      project.id,
      "build",
    );
    if (!buildEnabled) {
      return write
        ? {
            allowed: false,
            status: 400,
            message:
              "Cannot push: this project does not have Build enabled. Turn it on in Settings.",
          }
        : notFound;
    }

    const row = await this.repositories.findByProject(project.id);
    if (
      !row ||
      row.id !== payload.repoId ||
      (input.legacyRepoSlug &&
        input.legacyRepoSlug !== input.projectSlug &&
        input.legacyRepoSlug !== row.slug)
    ) {
      return notFound;
    }

    if (write && !payload.write) {
      return {
        allowed: false,
        status: 403,
        message: "Job git token is read-only",
      };
    }

    const job = await this.hostJobs.findOne({
      where: {
        id: { eq: payload.jobId },
        projectId: { eq: project.id },
      },
    });
    if (!job || job.status !== "running") {
      return {
        allowed: false,
        status: 401,
        message: "Job git token is no longer active",
      };
    }

    return {
      allowed: true,
      repository: row,
      user: {
        id: payload.userId ?? `job:${payload.jobId}`,
        roles: ["user"],
      },
      viaJobToken: true,
      jobId: payload.jobId,
      ...(payload.tagsOnly ? { tagsOnly: true } : {}),
    };
  }

  /**
   * Extract the password from an HTTP Basic authorization header.
   */
  protected passwordOf(authorization?: string): string | undefined {
    const match = /^Basic\s+(\S+)$/i.exec(authorization ?? "");
    if (!match?.[1]) return undefined;
    let decoded: string;
    try {
      decoded = atob(match[1]);
    } catch {
      return undefined;
    }
    const colon = decoded.indexOf(":");
    const password = colon === -1 ? "" : decoded.slice(colon + 1);
    return password || undefined;
  }
}

export type GitAccessDecision =
  | {
      allowed: true;
      repository: CodeRepository;
      user: UserAccountToken;
      /**
       * A job's `lgt_` token rather than a member's own credential: it never
       * passes the default branch's Verify protection by an option.
       */
      viaJobToken: boolean;
      /**
       * The job whose `lgt_` token it is, read from its signed payload.
       */
      jobId?: string;
      /**
       * A push may only create tags (#Q5852): a protected CI run's token.
       */
      tagsOnly?: boolean;
    }
  | {
      allowed: false;
      status: 400 | 401 | 403 | 404;
      message: string;
    };
