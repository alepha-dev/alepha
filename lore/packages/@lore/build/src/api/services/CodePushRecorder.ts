import {
  CommitReferenceRegistry,
  auditActor,
  auditScope,
} from "@lore/core/api";
import { $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import {
  AUTHORIZED_CONTEXT_KEY,
  type UserAccountToken,
  withAuthorizedContext,
} from "alepha/security";

import { GitBackend, type GitCommit } from "../backends/GitBackend.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { CodeBackupJobs } from "../jobs/CodeBackupJobs.ts";
import { CodeDependencyJobs } from "../jobs/CodeDependencyJobs.ts";
import { CodeIndexJobs } from "../jobs/CodeIndexJobs.ts";
import { BuildAudits } from "./BuildAudits.ts";
import { CiOrchestratorService } from "./CiOrchestratorService.ts";
import { CodeCommitIndex } from "./CodeCommitIndex.ts";
import { type GitRefCommand, GitReceivePack } from "./GitReceivePack.ts";

/**
 * Post-push recorder (#Q3945, #Q5377): reads the `git-receive-pack` report
 * stream as it passes to the client, then records accepted branch commits on
 * referenced `#Q<n>` quests via {@link CommitReferenceRegistry}, writes a
 * `code:push` audit entry, and schedules a debounced `code.backup` job.
 *
 * Pushes carrying push-option `lore-import` record the audit row and backup
 * trigger without linking historical commits to quests.
 */
export class CodePushRecorder {
  public static readonly LIMIT = 1000;
  public static readonly RESPONSE_LIMIT = 1024 * 1024;

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly backend = $inject(GitBackend);
  protected readonly receivePack = $inject(GitReceivePack);
  protected readonly references = $inject(CommitReferenceRegistry);
  protected readonly audits = $inject(BuildAudits);
  protected readonly backups = $inject(CodeBackupJobs);
  protected readonly index = $inject(CodeCommitIndex);
  protected readonly indexJobs = $inject(CodeIndexJobs);
  protected readonly dependencyJobs = $inject(CodeDependencyJobs);
  protected readonly ci = $inject(CiOrchestratorService);

  /**
   * Pass the response stream through unchanged, running {@link record} once
   * the stream completes.
   */
  public watch(
    body: ReadableStream<Uint8Array>,
    push: CodePush,
  ): ReadableStream<Uint8Array> {
    const authorized = Boolean(
      this.alepha.context.get<boolean>(AUTHORIZED_CONTEXT_KEY),
    );
    const kept: Uint8Array[] = [];
    let size = 0;
    return body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          if (size < CodePushRecorder.RESPONSE_LIMIT) {
            kept.push(chunk);
            size += chunk.length;
          }
          controller.enqueue(chunk);
        },
        flush: async () => {
          const response = new Uint8Array(size);
          let offset = 0;
          for (const chunk of kept) {
            response.set(chunk, offset);
            offset += chunk.length;
          }
          const run = () =>
            this.record(push, response).catch((error) =>
              this.log.warn("Could not record a push", {
                repository: push.repository.id,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
          await (authorized ? withAuthorizedContext(this.alepha, run) : run());
        },
      }),
    );
  }

  public async record(push: CodePush, response: Uint8Array): Promise<void> {
    const accepted = this.receivePack.acceptedRefs(response, push.capabilities);
    const updated = push.commands.filter((command) =>
      accepted.has(command.ref),
    );
    if (updated.length === 0) return;

    const imported = push.pushOptions.includes("lore-import");
    const defaultRef = `refs/heads/${push.repository.defaultBranch}`;
    const commits = new Map<string, GitCommit>();
    const defaultBranchCommits: GitCommit[] = [];
    let defaultBranchTip: string | undefined;
    if (!imported) {
      for (const command of updated) {
        if (
          !command.ref.startsWith("refs/heads/") ||
          command.oldId === GitReceivePack.ZERO ||
          command.newId === GitReceivePack.ZERO
        ) {
          continue;
        }
        const listed = await this.backend.commits(push.repository.backendRef, {
          from: command.oldId,
          to: command.newId,
          limit: CodePushRecorder.LIMIT,
        });
        for (const commit of listed) commits.set(commit.sha, commit);
        if (command.ref === defaultRef) {
          defaultBranchTip = command.newId;
          defaultBranchCommits.push(...listed);
        }
      }
    }

    const result = await this.references.record({
      projectId: push.repository.projectId,
      userId: push.user.id,
      repo: push.repoPath,
      commits: [...commits.values()],
    });

    // Quest Flow (#Q5761): when commits naming `#Q<n>` reach the default branch
    // on Lore Git (e.g. Lander fast-forwarding `lore/land -> main`), notify
    // Plan so landing quests and epics auto-complete.
    if (defaultBranchTip && defaultBranchCommits.length > 0) {
      const numbers = [
        ...new Set(
          defaultBranchCommits.flatMap((commit) =>
            [...commit.message.matchAll(/(?<![\w#])#Q(\d{1,7})\b/gi)].map((m) =>
              Number(m[1]),
            ),
          ),
        ),
      ];
      if (numbers.length > 0) {
        await this.references.landed({
          projectId: push.repository.projectId,
          commitSha: defaultBranchTip,
          branch: push.repository.defaultBranch,
          numbers,
          commits: defaultBranchCommits.map(({ sha, message }) => ({
            sha,
            message,
          })),
          ...(push.jobId ? { jobId: push.jobId } : {}),
        });
      }
    }

    await this.indexPush(push, updated, imported).catch((error) =>
      this.log.warn("Could not index a push", {
        repository: push.repository.id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );

    await this.ci
      .onPush(push.repository, updated, push.user, imported)
      .catch((error) =>
        this.log.warn("Could not trigger CI pipelines after push", {
          repository: push.repository.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

    await this.backups.schedule(push.repository.id).catch((error) =>
      this.log.warn("Could not schedule repository backup after push", {
        repository: push.repository.id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );

    // An import and the first push count too: both bring a default branch.
    const moved = updated.some(
      (command) =>
        command.ref === defaultRef && command.newId !== GitReceivePack.ZERO,
    );
    if (moved) {
      await this.dependencyJobs.start(push.repository.id).catch((error) =>
        this.log.warn("Could not check the dependencies after a push", {
          repository: push.repository.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }

    await this.audits.code.logSuccess("push", {
      ...auditActor(push.user),
      ...auditScope(push.repository.projectId),
      resourceType: "code",
      resourceId: push.repository.slug,
      description: push.repoPath,
      metadata: {
        refs: updated.map((command) => command.ref),
        commits: commits.size,
        quests: result.quests,
        ...(imported ? { import: true } : {}),
      },
    });
  }

  /**
   * The commit index of a push (#Q4132, #Q5379): every branch it created or
   * moved, all parents walked, at most {@link CodeCommitIndex.PUSH_INLINE}
   * commits before the push answers. The rest, and an import, go to the
   * backfill job, which resumes from the frontier the walk left.
   */
  protected async indexPush(
    push: CodePush,
    updated: GitRefCommand[],
    imported: boolean,
  ): Promise<void> {
    const tips = updated
      .filter(
        (command) =>
          command.ref.startsWith("refs/heads/") &&
          command.newId !== GitReceivePack.ZERO,
      )
      .map((command) => command.newId);
    if (tips.length === 0) return;
    if (imported) {
      await this.indexJobs.start(push.repository.id);
      return;
    }
    const result = await this.index.walk(
      push.repository,
      tips,
      CodeCommitIndex.PUSH_INLINE,
    );
    if (result.remaining) await this.indexJobs.start(push.repository.id);
  }
}

export interface CodePush {
  repository: CodeRepository;
  repoPath: string;
  user: UserAccountToken;
  /**
   * The job that pushed, when a job's git token authenticated the push.
   */
  jobId?: string;
  commands: GitRefCommand[];
  capabilities: string[];
  pushOptions: string[];
}
