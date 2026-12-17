import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import type { HostJob } from "../entities/hostJobs.ts";
import {
  type CodeForgeGitToken,
  CodeForgeRegistry,
} from "./CodeForgeRegistry.ts";
import { GitHubCodeForgeProvider } from "./GitHubCodeForgeProvider.ts";
import type { GitHubPermissions } from "./GitHubTokenService.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * What a job's spec carries for GitHub (#Q4361's wire).
 */
export interface AgentJobGitHubCredential {
  token: string;
  expiresAt: string;
  botName: string;
  botEmail: string;
  /**
   * Another forge's credential (#Q4971): its provider, the host the git
   * credential helper answers for, and the username it gives. Absent, it
   * is GitHub's (`github.com`, `x-access-token`).
   */
  provider?: string;
  host?: string;
  username?: string;
}

/**
 * An agent job's GitHub token (#Q4365, epic #E177): the Lore half of "no gh
 * sign-in on an Agent host".
 *
 * Minted when the host pulls the job's spec, like the job key, for the
 * project's connected repository and nothing else, and never written to the
 * `host_jobs` row or its input: a queued job holds nothing that could
 * expire or leak. Sent only to a host whose Bay says it runs job tokens
 * (`jobsGitHubTokens`), since an older Bay refuses a spec with a field it
 * does not know.
 *
 * ## The two permission sets
 *
 * The epic review's answer to item 1: `contents` follows the job's source,
 * `read` for a read job and `write` for a write job; every read and write
 * job also gets `pull_requests: write` (review-pr posts its review) and
 * `checks`, `actions`, `statuses`, `metadata` read. A `none` job gets no
 * token. These two are the only sets a job can carry.
 */
export class AgentJobGitHub {
  public static readonly JOB_READ: GitHubPermissions =
    GitHubCodeForgeProvider.JOB_READ;

  public static readonly JOB_WRITE: GitHubPermissions =
    GitHubCodeForgeProvider.JOB_WRITE;

  public static readonly MIN_LIFETIME_MS =
    GitHubCodeForgeProvider.MIN_LIFETIME_MS;

  protected readonly log = $logger();
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly forges = $inject(CodeForgeRegistry);
  // Registers the GitHub forge, so whoever injects this one has it.
  protected readonly github = $inject(GitHubCodeForgeProvider);

  /**
   * The job's permission set, or none for a job with no code.
   */
  permissionsOf(job: Pick<HostJob, "input">): GitHubPermissions | undefined {
    const mode = job.input.source?.mode;
    if (mode === "read") return AgentJobGitHub.JOB_READ;
    if (mode === "write") return AgentJobGitHub.JOB_WRITE;
    return undefined;
  }

  /**
   * Whether a job of this project would carry a token on a host that runs
   * them: the project is connected to GitHub.
   */
  async covers(projectId: number): Promise<boolean> {
    return (await this.repositories.connectionOf(projectId)) !== undefined;
  }

  /**
   * The credential for a job's spec, or undefined: no code, no connection,
   * or GitHub refused (a revoked installation), in which case the job falls
   * back to the host's own login and says so on its page.
   */
  async credentialFor(
    job: Pick<HostJob, "id" | "projectId" | "input" | "startedBy">,
  ): Promise<AgentJobGitHubCredential | undefined> {
    const token = await this.gitTokenFor(job, "github");
    if (!token) return undefined;
    return {
      token: token.token,
      expiresAt: token.expiresAt ?? "",
      botName: token.botName,
      botEmail: token.botEmail,
    };
  }

  /**
   * A job spec's forge credential, whatever the forge of the project's
   * repository (#Q4971): GitHub's as {@link credentialFor}, another forge's
   * with the host and username its git credential helper needs.
   */
  async forgeCredentialFor(
    job: Pick<HostJob, "id" | "projectId" | "input" | "startedBy">,
  ): Promise<AgentJobGitHubCredential | undefined> {
    const token = await this.gitTokenFor(job);
    if (!token) return undefined;
    return {
      token: token.token,
      expiresAt: token.expiresAt ?? "",
      botName: token.botName,
      botEmail: token.botEmail,
      ...(token.provider !== "github"
        ? {
            provider: token.provider,
            host: token.host,
            username: token.username,
          }
        : {}),
    };
  }

  /**
   * Whether the project's repository is connected through a forge other
   * than GitHub (#Q4971), whose jobs carry its credential too.
   */
  async onOtherForge(projectId: number): Promise<boolean> {
    const connection = await this.repositories.connectionOf(projectId);
    return connection !== undefined && connection.codeProvider !== "github";
  }

  /**
   * The forge-neutral credential of a job (#E205's `/git-token`, #Q4970),
   * minted by the forge its project's repository lives on, or undefined: no
   * code, no connection, a forge other than `only`, or the forge refused, in
   * which case the job runs on the host's own login and says so.
   */
  async gitTokenFor(
    job: Pick<HostJob, "id" | "projectId" | "input" | "startedBy">,
    only?: string,
  ): Promise<CodeForgeGitToken | undefined> {
    const permissions = this.permissionsOf(job);
    if (!permissions) return undefined;
    const connection = await this.repositories.connectionOf(job.projectId);
    if (!connection) return undefined;
    if (only && connection.codeProvider !== only) return undefined;
    try {
      return await this.forges.require(connection.codeProvider).mintGitToken({
        row: connection,
        write: permissions === AgentJobGitHub.JOB_WRITE,
        job: {
          id: job.id,
          ...(job.startedBy ? { userId: job.startedBy } : {}),
        },
      });
    } catch (error) {
      this.log.warn(
        "No GitHub token for the job: it runs on the host's login",
        {
          jobId: job.id,
          reason: error instanceof Error ? error.message : String(error),
        },
      );
      return undefined;
    }
  }
}
