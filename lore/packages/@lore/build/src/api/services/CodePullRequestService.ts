import {
  JobKeyService,
  ProjectRepositoryService,
  type PullRequestChange,
  PullRequestStateService,
} from "@lore/core/api";
import {
  type ProjectRepository,
  type PullRequestRow,
  displayName,
  projects,
} from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { type UserEntity, users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, $sequence, DatabaseProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { GitBackend, type GitPerson } from "../backends/GitBackend.ts";
import {
  type CodeCommitStatusRow,
  codeCommitStatuses,
} from "../entities/codeCommitStatuses.ts";
import {
  type CodePullRequestCommentRow,
  codePullRequestComments,
} from "../entities/codePullRequestComments.ts";
import {
  type CodePullRequestReviewRow,
  codePullRequestReviews,
} from "../entities/codePullRequestReviews.ts";
import {
  type CodePullRequestRow,
  codePullRequests,
} from "../entities/codePullRequests.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { CodeBackupJobs } from "../jobs/CodeBackupJobs.ts";
import { CodeIndexJobs } from "../jobs/CodeIndexJobs.ts";
import type { CodeCommitStatus } from "../schemas/codeCommitStatusSchema.ts";
import type { CodeCommitStatusSet } from "../schemas/codeCommitStatusSetSchema.ts";
import type { CodeMergeStrategy } from "../schemas/codeMergeStrategySchema.ts";
import type { CodePullRequestAuthor } from "../schemas/codePullRequestAuthorSchema.ts";
import type { CodePullRequestCommentCreate } from "../schemas/codePullRequestCommentCreateSchema.ts";
import type { CodePullRequestComment } from "../schemas/codePullRequestCommentSchema.ts";
import type { CodePullRequestCreate } from "../schemas/codePullRequestCreateSchema.ts";
import type { CodePullRequestDetail } from "../schemas/codePullRequestDetailSchema.ts";
import type { CodePullRequestMergeResult } from "../schemas/codePullRequestMergeResultSchema.ts";
import type { CodePullRequestMerge } from "../schemas/codePullRequestMergeSchema.ts";
import type { CodePullRequestReviewCreate } from "../schemas/codePullRequestReviewCreateSchema.ts";
import type { CodePullRequestReview } from "../schemas/codePullRequestReviewSchema.ts";
import type { CodePullRequestState } from "../schemas/codePullRequestStateSchema.ts";
import type { CodePullRequestSummary } from "../schemas/codePullRequestSummarySchema.ts";
import type { CodePullRequestUpdate } from "../schemas/codePullRequestUpdateSchema.ts";
import { CiOrchestratorService } from "./CiOrchestratorService.ts";
import { CodeCommitIndex } from "./CodeCommitIndex.ts";
import { type GitRefCommand, GitReceivePack } from "./GitReceivePack.ts";
import { GitRepoLock } from "./GitRepoLock.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";

/**
 * Native Lore pull requests, inline review comments, reviews, commit statuses,
 * push synchronization, and bare-repo fast-forward/squash merging (#Q5442,
 * #E225).
 *
 * Keeps `@lore/core`'s `pull_requests` table and `project_events`
 * transactionally in sync whenever the repository matches the project's
 * connected `project_repositories` row, invoking
 * {@link PullRequestStateService.notify} right after each transaction commits.
 */
export class CodePullRequestService {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly backend = $inject(GitBackend);
  protected readonly locks = $inject(GitRepoLock);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly projectRepos = $inject(ProjectRepositoryService);
  protected readonly prStates = $inject(PullRequestStateService);
  protected readonly backups = $inject(CodeBackupJobs);
  protected readonly index = $inject(CodeCommitIndex);
  protected readonly indexJobs = $inject(CodeIndexJobs);

  protected readonly prs = $repository(codePullRequests);
  protected readonly comments = $repository(codePullRequestComments);
  protected readonly reviews = $repository(codePullRequestReviews);
  protected readonly statuses = $repository(codeCommitStatuses);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);

  /**
   * Per-repository monotonic counter for `code_pull_requests.number`.
   * `$sequence` keys its counter on this property name: renaming it requires
   * migrating `alepha_sequences`.
   */
  protected codePullRequestNumber = $sequence();

  // ---- reads -------------------------------------------------------------

  public async list(
    repository: CodeRepository,
    filter: {
      state?: CodePullRequestState | "all";
      states?: CodePullRequestState[];
      headRef?: string;
      baseRef?: string;
      authorId?: string;
      limit?: number;
      offset?: number;
      baseUrl?: string;
    } = {},
  ): Promise<{ pullRequests: CodePullRequestSummary[]; total: number }> {
    const where: Record<string, unknown> = {
      repositoryId: { eq: repository.id },
      ...(filter.states && filter.states.length > 0
        ? { state: { inArray: filter.states } }
        : filter.state && filter.state !== "all"
          ? { state: { eq: filter.state } }
          : {}),
      ...(filter.headRef ? { headRef: { eq: filter.headRef } } : {}),
      ...(filter.baseRef ? { baseRef: { eq: filter.baseRef } } : {}),
      ...(filter.authorId ? { authorId: { eq: filter.authorId } } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prs.count(where as never),
      this.prs.findMany({
        where: where as never,
        orderBy: [{ column: "number", direction: "desc" }],
        limit: Math.min(Math.max(filter.limit ?? 50, 1), 200),
        offset: Math.max(filter.offset ?? 0, 0),
      }),
    ]);
    const summaries = await this.summarizeMany(
      repository,
      rows,
      filter.baseUrl,
    );
    return { pullRequests: summaries, total };
  }

  public async get(
    repository: CodeRepository,
    number: number,
    options: { baseUrl?: string } = {},
  ): Promise<CodePullRequestDetail> {
    const row = await this.findRow(repository.id, number);
    if (!row) {
      throw new NotFoundError(
        `Pull request #${number} not found in ${repository.slug}.`,
      );
    }
    return this.detailOf(repository, row, options.baseUrl);
  }

  public async findByNumber(
    repositoryId: number,
    number: number,
  ): Promise<CodePullRequestRow | undefined> {
    return this.findRow(repositoryId, number);
  }

  public async listStatuses(
    repository: CodeRepository,
    sha: string,
  ): Promise<CodeCommitStatus[]> {
    const cleanSha = this.assertSha(sha);
    const rows = await this.statuses.findMany({
      where: {
        repositoryId: { eq: repository.id },
        sha: { eq: cleanSha },
      },
      orderBy: [{ column: "context", direction: "asc" }],
    });
    return rows.map((row) => this.statusResource(row));
  }

  // ---- mutations ---------------------------------------------------------

  public async create(
    repository: CodeRepository,
    user: UserAccountToken | undefined,
    input: CodePullRequestCreate,
    options: { baseUrl?: string } = {},
  ): Promise<CodePullRequestDetail> {
    const baseRef = this.cleanBranchName(
      input.baseRef ?? repository.defaultBranch,
    );
    const headRef = this.cleanBranchName(input.headRef);
    if (headRef === baseRef) {
      throw new BadRequestError(
        `Head branch "${headRef}" and base branch "${baseRef}" must be different.`,
      );
    }
    const [baseSha, headSha] = await Promise.all([
      this.backend.resolve(repository.backendRef, `refs/heads/${baseRef}`),
      this.backend.resolve(repository.backendRef, `refs/heads/${headRef}`),
    ]);
    if (!baseSha) {
      throw new BadRequestError(`Base branch "${baseRef}" does not exist.`);
    }
    if (!headSha) {
      throw new BadRequestError(`Head branch "${headRef}" does not exist.`);
    }
    await this.assertCommitsAhead(
      repository.backendRef,
      baseRef,
      baseSha,
      headRef,
      headSha,
    );

    const [mergeableState, existingStatuses, connection, projectSlug, authors] =
      await Promise.all([
        this.computeMergeableState(repository.backendRef, baseSha, headSha),
        this.statuses.findMany({
          where: { repositoryId: { eq: repository.id }, sha: { eq: headSha } },
        }),
        this.connectedConnection(repository),
        this.projectSlugOf(repository.projectId),
        this.loadAuthors([user?.id]),
      ]);
    const statusRollup = this.rollupStatuses(existingStatuses);
    const author = user?.id ? authors.get(user.id) : undefined;
    const authorLogin = author ? author.username || author.name : undefined;
    const now = this.dt.nowISOString();
    const state: CodePullRequestState = input.draft ? "draft" : "open";

    const title = input.title.trim();
    if (!title) {
      throw new BadRequestError("Pull request title cannot be blank.");
    }
    const { row, change } = await this.database.transactional(async () => {
      await this.assertNoDuplicateOpen(repository.id, headRef, baseRef);
      const number = await this.codePullRequestNumber.next(
        String(repository.id),
      );
      const created = await this.prs.create({
        id: crypto.randomUUID(),
        projectId: repository.projectId,
        repositoryId: repository.id,
        number,
        title,
        ...(input.body !== undefined ? { body: input.body } : {}),
        headRef,
        baseRef,
        headSha,
        state,
        mergeableState,
        ...(user?.id ? { authorId: user.id } : {}),
        ...(state === "open" ? { readyAt: now } : {}),
      });
      const synced = connection
        ? await this.prStates.syncNative({
            connection,
            number: created.number,
            title: created.title,
            url: this.urlOf(
              repository,
              projectSlug,
              created.number,
              connection.baseUrl,
            ),
            headRef: created.headRef,
            baseRef: created.baseRef,
            headSha: created.headSha,
            state: created.state,
            checks: statusRollup.checks,
            review: "none",
            mergeableState,
            statuses: statusRollup.statuses,
            failingChecks: statusRollup.failingChecks,
            ...(authorLogin ? { authorLogin } : {}),
            ...(created.readyAt ? { readyAt: created.readyAt } : {}),
            event: "pull_request",
            action: "opened",
            ...(user?.id ? { actorId: user.id } : {}),
            ...(created.body ? { body: created.body } : {}),
          })
        : undefined;
      return { row: created, change: synced };
    });

    await this.updatePullRef(repository.backendRef, row.number, headSha);
    if (change) await this.prStates.notify(change);

    await this.alepha
      .inject(CiOrchestratorService)
      .onPullRequest(
        repository,
        {
          number: row.number,
          headRef,
          baseRef,
          headSha,
          baseSha,
        },
        user,
      )
      .catch((error) =>
        this.log.warn("Could not trigger pull_request CI on PR create", {
          repository: repository.id,
          pr: row.number,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

    return this.detailOf(repository, row, options.baseUrl, {
      projectSlug,
      authors,
      emptyRelations: true,
    });
  }

  public async update(
    repository: CodeRepository,
    number: number,
    user: UserAccountToken | undefined,
    input: CodePullRequestUpdate,
    options: { baseUrl?: string } = {},
  ): Promise<CodePullRequestDetail> {
    const existing = await this.requireRow(repository, number);
    const nextBaseRef =
      input.baseRef !== undefined
        ? this.cleanBranchName(input.baseRef)
        : existing.baseRef;
    let nextMergeableState = existing.mergeableState;

    if (nextBaseRef !== existing.baseRef) {
      if (existing.state === "merged" || existing.state === "closed") {
        throw new BadRequestError(
          `Cannot change the base branch of a ${existing.state} pull request.`,
        );
      }
      if (nextBaseRef === existing.headRef) {
        throw new BadRequestError(
          `Base branch "${nextBaseRef}" cannot be the same as head branch "${existing.headRef}".`,
        );
      }
      const [baseSha, headSha] = await Promise.all([
        this.backend.resolve(
          repository.backendRef,
          `refs/heads/${nextBaseRef}`,
        ),
        this.backend.resolve(
          repository.backendRef,
          `refs/heads/${existing.headRef}`,
        ),
      ]);
      if (!baseSha) {
        throw new BadRequestError(
          `Base branch "${nextBaseRef}" does not exist.`,
        );
      }
      if (!headSha) {
        throw new BadRequestError(
          `Head branch "${existing.headRef}" does not exist.`,
        );
      }
      await this.assertCommitsAhead(
        repository.backendRef,
        nextBaseRef,
        baseSha,
        existing.headRef,
        headSha,
      );
      await this.assertNoDuplicateOpen(
        repository.id,
        existing.headRef,
        nextBaseRef,
        existing.id,
      );
      nextMergeableState = await this.computeMergeableState(
        repository.backendRef,
        baseSha,
        headSha,
      );
    }

    const trimmedTitle =
      input.title !== undefined ? input.title.trim() : undefined;
    if (trimmedTitle !== undefined && !trimmedTitle) {
      throw new BadRequestError("Pull request title cannot be blank.");
    }
    const patch: Partial<CodePullRequestRow> = {
      ...(trimmedTitle !== undefined ? { title: trimmedTitle } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(nextBaseRef !== existing.baseRef ? { baseRef: nextBaseRef } : {}),
      ...(nextMergeableState !== existing.mergeableState
        ? { mergeableState: nextMergeableState }
        : {}),
    };
    if (Object.keys(patch).length === 0) {
      return this.detailOf(repository, existing, options.baseUrl);
    }

    const connection = await this.connectedConnection(repository);
    const projectSlug = await this.projectSlugOf(repository.projectId);
    const authorLogin = await this.loginOf(existing.authorId);

    const { row, change } = await this.database.transactional(async () => {
      const updated = await this.prs.updateById(existing.id, patch);
      const synced = connection
        ? await this.syncRowInTx(repository, updated, connection, projectSlug, {
            event: "pull_request",
            action: "edited",
            actorId: user?.id,
            authorLogin,
          })
        : undefined;
      return { row: updated, change: synced };
    });

    if (change) await this.prStates.notify(change);
    return this.detailOf(repository, row, options.baseUrl);
  }

  public async setReady(
    repository: CodeRepository,
    number: number,
    user: UserAccountToken | undefined,
    draft = false,
    options: { baseUrl?: string } = {},
  ): Promise<CodePullRequestDetail> {
    const existing = await this.requireRow(repository, number);
    if (existing.state === "merged" || existing.state === "closed") {
      throw new BadRequestError(
        `Cannot change draft status of a ${existing.state} pull request.`,
      );
    }
    const targetState: CodePullRequestState = draft ? "draft" : "open";
    if (existing.state === targetState) {
      return this.detailOf(repository, existing, options.baseUrl);
    }

    const now = this.dt.nowISOString();
    const connection = await this.connectedConnection(repository);
    const projectSlug = await this.projectSlugOf(repository.projectId);
    const authorLogin = await this.loginOf(existing.authorId);

    const { row, change } = await this.database.transactional(async () => {
      const updated = await this.prs.updateById(existing.id, {
        state: targetState,
        ...(targetState === "open" ? { readyAt: now } : {}),
      });
      const synced = connection
        ? await this.syncRowInTx(repository, updated, connection, projectSlug, {
            event: "pull_request",
            action: draft ? "converted_to_draft" : "ready_for_review",
            actorId: user?.id,
            authorLogin,
          })
        : undefined;
      return { row: updated, change: synced };
    });

    if (change) await this.prStates.notify(change);
    return this.detailOf(repository, row, options.baseUrl);
  }

  public async close(
    repository: CodeRepository,
    number: number,
    user: UserAccountToken | undefined,
    reopen = false,
    options: { baseUrl?: string } = {},
  ): Promise<CodePullRequestDetail> {
    const existing = await this.requireRow(repository, number);
    if (existing.state === "merged") {
      throw new BadRequestError(
        reopen
          ? "A merged pull request cannot be reopened."
          : "A merged pull request cannot be closed.",
      );
    }

    const connection = await this.connectedConnection(repository);
    const projectSlug = await this.projectSlugOf(repository.projectId);
    const authorLogin = await this.loginOf(existing.authorId);
    const now = this.dt.nowISOString();

    if (reopen) {
      if (existing.state === "open" || existing.state === "draft") {
        return this.detailOf(repository, existing, options.baseUrl);
      }
      const [baseSha, headSha] = await Promise.all([
        this.backend.resolve(
          repository.backendRef,
          `refs/heads/${existing.baseRef}`,
        ),
        this.backend.resolve(
          repository.backendRef,
          `refs/heads/${existing.headRef}`,
        ),
      ]);
      if (!headSha) {
        throw new BadRequestError(
          `Head branch "${existing.headRef}" no longer exists and cannot be reopened.`,
        );
      }
      if (!baseSha) {
        throw new BadRequestError(
          `Base branch "${existing.baseRef}" no longer exists.`,
        );
      }
      await this.assertCommitsAhead(
        repository.backendRef,
        existing.baseRef,
        baseSha,
        existing.headRef,
        headSha,
      );
      await this.assertNoDuplicateOpen(
        repository.id,
        existing.headRef,
        existing.baseRef,
        existing.id,
      );
      const mergeableState = await this.computeMergeableState(
        repository.backendRef,
        baseSha,
        headSha,
      );

      const { row, change } = await this.database.transactional(async () => {
        const updated = await this.prs.updateById(existing.id, {
          state: "open",
          headSha,
          mergeableState,
          closedAt: null as never,
          readyAt: now,
        });
        const synced = connection
          ? await this.syncRowInTx(
              repository,
              updated,
              connection,
              projectSlug,
              {
                event: "pull_request",
                action: "reopened",
                actorId: user?.id,
                authorLogin,
              },
            )
          : undefined;
        return { row: updated, change: synced };
      });

      await this.updatePullRef(repository.backendRef, row.number, headSha);
      if (change) await this.prStates.notify(change);

      await this.alepha
        .inject(CiOrchestratorService)
        .onPullRequest(
          repository,
          {
            number: row.number,
            headRef: row.headRef,
            baseRef: row.baseRef,
            headSha,
            baseSha,
          },
          user,
        )
        .catch((error) =>
          this.log.warn("Could not trigger pull_request CI on PR reopen", {
            repository: repository.id,
            pr: row.number,
            error: error instanceof Error ? error.message : String(error),
          }),
        );

      return this.detailOf(repository, row, options.baseUrl);
    }

    if (existing.state === "closed") {
      return this.detailOf(repository, existing, options.baseUrl);
    }
    const { row, change } = await this.database.transactional(async () => {
      const updated = await this.prs.updateById(existing.id, {
        state: "closed",
        closedAt: now,
      });
      const synced = connection
        ? await this.syncRowInTx(repository, updated, connection, projectSlug, {
            event: "pull_request",
            action: "closed",
            actorId: user?.id,
            authorLogin,
          })
        : undefined;
      return { row: updated, change: synced };
    });

    if (change) await this.prStates.notify(change);

    await this.alepha
      .inject(CiOrchestratorService)
      .cancelPullRequestRuns(repository, row.number, user?.id)
      .catch((error) =>
        this.log.warn("Could not cancel pull_request CI runs on PR close", {
          repository: repository.id,
          pr: row.number,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

    return this.detailOf(repository, row, options.baseUrl);
  }

  // ---- comments & reviews ------------------------------------------------

  public async createComment(
    repository: CodeRepository,
    number: number,
    user: UserAccountToken | undefined,
    input: CodePullRequestCommentCreate,
  ): Promise<CodePullRequestComment> {
    const pr = await this.requireRow(repository, number);
    let path: string | undefined;
    let side = input.side;
    let line = input.line;
    let commitSha = input.commitSha;

    if (input.parentId) {
      const parent = await this.comments.findById(input.parentId);
      if (!parent || parent.pullRequestId !== pr.id) {
        throw new NotFoundError(
          "Parent comment not found on this pull request.",
        );
      }
      if (parent.parentId) {
        throw new BadRequestError("Replies must target a root comment.");
      }
      if (
        input.path !== undefined ||
        input.side !== undefined ||
        input.line !== undefined
      ) {
        throw new BadRequestError(
          "Replies inherit their root comment's location and cannot set path, side, or line.",
        );
      }
      path = parent.path;
      side = parent.side;
      line = parent.line;
      commitSha = parent.commitSha;
    } else if (input.path !== undefined) {
      const clean = GitBackend.cleanPath(input.path);
      if (!clean) {
        throw new BadRequestError(`Invalid file path "${input.path}".`);
      }
      if (!side || !line) {
        throw new BadRequestError(
          "Inline diff comments require path, side ('old' or 'new'), and line (>= 1).",
        );
      }
      path = clean;
      commitSha = commitSha ?? pr.headSha;
    } else if (side !== undefined || line !== undefined) {
      throw new BadRequestError("Inline side and line require a file path.");
    }

    const row = await this.comments.create({
      id: crypto.randomUUID(),
      pullRequestId: pr.id,
      ...(user?.id ? { authorId: user.id } : {}),
      body: input.body,
      ...(input.parentId ? { parentId: input.parentId } : {}),
      ...(path ? { path } : {}),
      ...(side ? { side } : {}),
      ...(line !== undefined ? { line } : {}),
      ...(commitSha ? { commitSha } : {}),
    });

    const authors = await this.loadAuthors([row.authorId]);
    return this.commentResource(row, pr.headSha, authors);
  }

  public async resolveComment(
    repository: CodeRepository,
    number: number,
    commentId: string,
    user: UserAccountToken | undefined,
    resolved: boolean,
  ): Promise<CodePullRequestComment> {
    const pr = await this.requireRow(repository, number);
    const existing = await this.comments.findById(commentId);
    if (!existing || existing.pullRequestId !== pr.id) {
      throw new NotFoundError("Comment not found on this pull request.");
    }
    if (existing.parentId) {
      throw new BadRequestError(
        "Only root comments can be resolved or unresolved.",
      );
    }
    const now = this.dt.nowISOString();
    const updated = await this.comments.updateById(existing.id, {
      resolvedAt: resolved ? now : (null as never),
      resolvedBy: resolved ? (user?.id ?? (null as never)) : (null as never),
    });
    const authors = await this.loadAuthors([
      updated.authorId,
      updated.resolvedBy,
    ]);
    return this.commentResource(updated, pr.headSha, authors);
  }

  public async createReview(
    repository: CodeRepository,
    number: number,
    user: UserAccountToken | undefined,
    input: CodePullRequestReviewCreate,
  ): Promise<CodePullRequestReview> {
    const pr = await this.requireRow(repository, number);
    if (
      (input.state === "approved" || input.state === "changes_requested") &&
      (pr.state === "merged" || pr.state === "closed")
    ) {
      throw new BadRequestError(
        `Cannot submit a ${input.state} review on a ${pr.state} pull request.`,
      );
    }
    if (
      (input.state === "approved" || input.state === "changes_requested") &&
      user?.id &&
      pr.authorId &&
      user.id === pr.authorId
    ) {
      throw new BadRequestError(
        "You cannot approve or request changes on your own pull request.",
      );
    }

    const connection = await this.connectedConnection(repository);
    const projectSlug = await this.projectSlugOf(repository.projectId);
    const authorLogin = await this.loginOf(pr.authorId);

    const { review, change } = await this.database.transactional(async () => {
      const created = await this.reviews.create({
        id: crypto.randomUUID(),
        pullRequestId: pr.id,
        ...(user?.id ? { authorId: user.id } : {}),
        state: input.state,
        ...(input.body !== undefined ? { body: input.body } : {}),
        commitSha: pr.headSha,
      });
      const synced = connection
        ? await this.syncRowInTx(repository, pr, connection, projectSlug, {
            event: "pull_request_review",
            action: "reviewed",
            actorId: user?.id,
            authorLogin,
          })
        : undefined;
      return { review: created, change: synced };
    });

    if (change) await this.prStates.notify(change);
    const authors = await this.loadAuthors([review.authorId]);
    return this.reviewResource(review, authors);
  }

  // ---- commit statuses ---------------------------------------------------

  public async setStatus(
    repository: CodeRepository,
    sha: string,
    user: UserAccountToken | undefined,
    input: CodeCommitStatusSet,
    options: { allowSystem?: boolean; projectSlug?: string } = {},
  ): Promise<CodeCommitStatus> {
    const [saved] = await this.setStatuses(
      repository,
      sha,
      user,
      [input],
      options,
    );
    return saved;
  }

  /**
   * Batched commit-status upsert for a single `(repository, sha)` (#Q5677):
   * validates all inputs, performs one `statuses.findMany`, batches inserts
   * with `createMany`, and syncs each matching open/draft PR once instead of
   * once per status context.
   */
  public async setStatuses(
    repository: CodeRepository,
    sha: string,
    user: UserAccountToken | undefined,
    inputs: CodeCommitStatusSet[],
    options: { allowSystem?: boolean; projectSlug?: string } = {},
  ): Promise<CodeCommitStatus[]> {
    if (!options.allowSystem) {
      await this.refuseJobKey(user, "set commit statuses");
    }
    const cleanSha = this.assertSha(sha);
    if (inputs.length === 0) return [];

    const normalized: Array<{
      context: string;
      state: CodeCommitStatusSet["state"];
      description: string | undefined;
      targetUrl: string | undefined;
    }> = [];
    const byContext = new Map<
      string,
      {
        context: string;
        state: CodeCommitStatusSet["state"];
        description: string | undefined;
        targetUrl: string | undefined;
      }
    >();
    for (const input of inputs) {
      const item = this.normalizeStatusInput(input);
      normalized.push(item);
      byContext.set(item.context, item);
    }
    const uniqueItems = [...byContext.values()];

    const connection = await this.connectedConnection(repository);
    const projectSlug = connection
      ? (options.projectSlug ??
        (await this.projectSlugOf(repository.projectId)))
      : "";

    const { savedByContext, changes } = await this.database.transactional(
      async () => {
        const existingForSha = await this.statuses.findMany({
          where: {
            repositoryId: { eq: repository.id },
            sha: { eq: cleanSha },
          },
        });
        const existingMap = new Map<string, CodeCommitStatusRow>(
          existingForSha.map((row) => [row.context, row]),
        );

        const toCreate: Array<{
          id: string;
          repositoryId: number;
          sha: string;
          context: string;
          state: CodeCommitStatusSet["state"];
          description?: string;
          targetUrl?: string;
          createdBy?: string;
        }> = [];
        const toUpdate: Array<{
          existing: CodeCommitStatusRow;
          item: (typeof uniqueItems)[number];
        }> = [];

        for (const item of uniqueItems) {
          const existing = existingMap.get(item.context);
          if (existing) {
            toUpdate.push({ existing, item });
          } else {
            toCreate.push({
              id: crypto.randomUUID(),
              repositoryId: repository.id,
              sha: cleanSha,
              context: item.context,
              state: item.state,
              ...(item.description !== undefined
                ? { description: item.description }
                : {}),
              ...(item.targetUrl ? { targetUrl: item.targetUrl } : {}),
              ...(user?.id ? { createdBy: user.id } : {}),
            });
          }
        }

        const savedMap = new Map<string, CodeCommitStatusRow>();
        if (toCreate.length > 0) {
          const createdRows = await this.statuses.createMany(toCreate);
          for (const row of createdRows) {
            savedMap.set(row.context, row);
            existingMap.set(row.context, row);
          }
        }
        for (const { existing, item } of toUpdate) {
          const nextDescription =
            item.description !== undefined ? item.description : undefined;
          const nextTargetUrl = item.targetUrl || undefined;
          const unchanged =
            existing.state === item.state &&
            (existing.description ?? undefined) === nextDescription &&
            (existing.targetUrl ?? undefined) === nextTargetUrl &&
            (!user?.id || existing.createdBy === user.id);
          if (unchanged) {
            savedMap.set(existing.context, existing);
            continue;
          }
          const updated = await this.statuses.updateById(existing.id, {
            state: item.state,
            description:
              item.description !== undefined
                ? item.description
                : (null as never),
            targetUrl: item.targetUrl ? item.targetUrl : (null as never),
            ...(user?.id ? { createdBy: user.id } : {}),
          });
          savedMap.set(updated.context, updated);
          existingMap.set(updated.context, updated);
        }

        const syncedChanges: PullRequestChange[] = [];
        if (connection) {
          const matchingPrs = await this.prs.findMany({
            where: {
              repositoryId: { eq: repository.id },
              headSha: { eq: cleanSha },
              state: { inArray: ["open", "draft"] },
            },
          });
          if (matchingPrs.length > 0) {
            const [authors, allReviews] = await Promise.all([
              this.loadAuthors(matchingPrs.map((pr) => pr.authorId)),
              this.reviews.findMany({
                where: {
                  pullRequestId: { inArray: matchingPrs.map((pr) => pr.id) },
                },
              }),
            ]);
            const reviewsByPr = new Map<string, CodePullRequestReviewRow[]>();
            for (const review of allReviews) {
              const list = reviewsByPr.get(review.pullRequestId) ?? [];
              list.push(review);
              reviewsByPr.set(review.pullRequestId, list);
            }
            const allStatusRows = [...existingMap.values()];
            for (const pr of matchingPrs) {
              const author = pr.authorId ? authors.get(pr.authorId) : undefined;
              const authorLogin = author
                ? author.username || author.name
                : undefined;
              const change = await this.syncRowInTx(
                repository,
                pr,
                connection,
                projectSlug,
                {
                  event: "status",
                  action: "updated",
                  actorId: user?.id,
                  authorLogin,
                  preloadedReviews: reviewsByPr.get(pr.id) ?? [],
                  preloadedStatuses: allStatusRows,
                },
              );
              syncedChanges.push(change);
            }
          }
        }
        return { savedByContext: savedMap, changes: syncedChanges };
      },
    );

    for (const change of changes) {
      await this.prStates.notify(change);
    }
    return normalized.map((item) =>
      this.statusResource(savedByContext.get(item.context)!),
    );
  }

  protected normalizeStatusInput(input: CodeCommitStatusSet): {
    context: string;
    state: CodeCommitStatusSet["state"];
    description: string | undefined;
    targetUrl: string | undefined;
  } {
    const context = input.context.trim();
    if (!context) {
      throw new BadRequestError("Commit status context cannot be blank.");
    }
    const targetUrl =
      input.targetUrl !== undefined ? input.targetUrl.trim() : undefined;
    if (targetUrl) {
      let hasDisallowedChar = false;
      for (let i = 0; i < targetUrl.length; i++) {
        const code = targetUrl.charCodeAt(i);
        if (code <= 0x20 || code === 0x7f) {
          hasDisallowedChar = true;
          break;
        }
      }
      const isRelativePath =
        targetUrl.startsWith("/") &&
        !targetUrl.startsWith("//") &&
        !hasDisallowedChar;
      if (!isRelativePath) {
        let parsed: URL;
        try {
          parsed = new URL(targetUrl);
        } catch {
          throw new BadRequestError(
            "Commit status targetUrl must be a valid http(s) URL or same-origin relative path.",
          );
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new BadRequestError(
            "Commit status targetUrl must use http or https.",
          );
        }
      }
    }
    return {
      context,
      state: input.state,
      description: input.description,
      targetUrl,
    };
  }

  // ---- bare-repo merge engine --------------------------------------------

  public async merge(
    repository: CodeRepository,
    number: number,
    user: UserAccountToken | undefined,
    input: CodePullRequestMerge = {},
    options: { allowSystem?: boolean; baseUrl?: string } = {},
  ): Promise<CodePullRequestMergeResult> {
    if (!options.allowSystem) {
      await this.refuseJobKey(user, "merge pull requests");
    }
    const strategy: CodeMergeStrategy = input.strategy ?? "ff";
    const connection = await this.connectedConnection(repository);
    const projectSlug = await this.projectSlugOf(repository.projectId);

    const outcome = await this.locks.withLock(
      repository.backendRef,
      async () => {
        const pr = await this.requireRow(repository, number);
        if (pr.state !== "open") {
          throw new BadRequestError(
            pr.state === "draft"
              ? "Draft pull requests must be marked ready before merging."
              : `Pull request #${number} is already ${pr.state}.`,
          );
        }

        const [baseSha, headSha] = await Promise.all([
          this.backend.resolve(
            repository.backendRef,
            `refs/heads/${pr.baseRef}`,
          ),
          this.backend.resolve(
            repository.backendRef,
            `refs/heads/${pr.headRef}`,
          ),
        ]);
        if (!baseSha) {
          throw new BadRequestError(
            `Base branch "${pr.baseRef}" no longer exists.`,
          );
        }
        if (!headSha) {
          throw new BadRequestError(
            `Head branch "${pr.headRef}" no longer exists.`,
          );
        }
        if (input.expectedHeadSha && input.expectedHeadSha !== headSha) {
          throw new ConflictError(
            `Pull request #${number} head moved: expected ${input.expectedHeadSha}, found ${headSha}.`,
          );
        }

        let mergeCommitSha: string;
        let landedCommits: Array<{ sha: string; message: string }> = [];

        if (strategy === "ff") {
          const ancestor = await this.backend.isAncestor(
            repository.backendRef,
            baseSha,
            headSha,
          );
          if (ancestor.kind !== "ok" || !ancestor.value) {
            throw new ConflictError(
              `Pull request #${number} is behind "${pr.baseRef}" and cannot be fast-forwarded. Rebase onto "${pr.baseRef}" or use squash merge.`,
            );
          }
          landedCommits = await this.backend.commits(repository.backendRef, {
            from: baseSha,
            to: headSha,
            limit: 1000,
          });
          await this.backend.updateRef(
            repository.backendRef,
            `refs/heads/${pr.baseRef}`,
            headSha,
            baseSha,
            { locked: true },
          );
          mergeCommitSha = headSha;
        } else {
          const merged = await this.backend.mergeTree(
            repository.backendRef,
            baseSha,
            headSha,
          );
          if (merged.kind === "conflict") {
            const detail = merged.conflicts.length
              ? ` Conflicts in: ${merged.conflicts.join(", ")}`
              : "";
            throw new ConflictError(
              `Pull request #${number} has merge conflicts with "${pr.baseRef}".${detail}`,
            );
          }
          const nowSec = Math.floor(this.dt.nowMillis() / 1000);
          const author = await this.gitPersonFor(
            pr.authorId,
            repository.backendRef,
            headSha,
            nowSec,
          );
          const committer = await this.gitPersonFor(
            user?.id,
            undefined,
            undefined,
            nowSec,
          );
          const message =
            input.commitMessage?.trim() ||
            (pr.body?.trim()
              ? `${pr.title} (#${pr.number})\n\n${pr.body.trim()}`
              : `${pr.title} (#${pr.number})`);
          mergeCommitSha = await this.backend.commitTree(
            repository.backendRef,
            {
              treeSha: merged.treeSha,
              parents: [baseSha],
              message,
              author,
              committer,
            },
          );
          await this.backend.updateRef(
            repository.backendRef,
            `refs/heads/${pr.baseRef}`,
            mergeCommitSha,
            baseSha,
            { locked: true },
          );
          landedCommits = [{ sha: mergeCommitSha, message }];
        }

        let branchDeleted = false;
        if (input.deleteBranch && pr.headRef !== repository.defaultBranch) {
          await this.backend
            .deleteRef(
              repository.backendRef,
              `refs/heads/${pr.headRef}`,
              headSha,
              { locked: true },
            )
            .then(() => {
              branchDeleted = true;
            })
            .catch((error) => {
              this.log.warn("Could not delete merged PR branch", {
                repository: repository.id,
                branch: pr.headRef,
                error: error instanceof Error ? error.message : String(error),
              });
            });
        }

        const now = this.dt.nowISOString();
        const authorLogin = await this.loginOf(pr.authorId);

        const { mergedRow, change } = await this.database.transactional(
          async () => {
            const updated = await this.prs.updateById(pr.id, {
              state: "merged",
              headSha,
              mergeStrategy: strategy,
              mergeCommitSha,
              mergeableState: "clean",
              ...(user?.id ? { mergedBy: user.id } : {}),
              mergedAt: now,
            });
            const synced = connection
              ? await this.syncRowInTx(
                  repository,
                  updated,
                  connection,
                  projectSlug,
                  {
                    event: "pull_request",
                    action: "closed",
                    actorId: user?.id,
                    authorLogin,
                  },
                )
              : undefined;
            return { mergedRow: updated, change: synced };
          },
        );

        return {
          row: mergedRow,
          change,
          baseSha,
          mergeCommitSha,
          landedCommits,
          branchDeleted,
        };
      },
    );

    // Best-effort commit index + backup after the lock is released.
    await this.index
      .walk(repository, [outcome.mergeCommitSha], CodeCommitIndex.PUSH_INLINE)
      .then((res) => {
        if (res.remaining) return this.indexJobs.start(repository.id);
      })
      .catch((error) =>
        this.log.warn("Could not index merged commit", {
          repository: repository.id,
          sha: outcome.mergeCommitSha,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    await this.backups.schedule(repository.id).catch((error) =>
      this.log.warn("Could not schedule backup after merge", {
        repository: repository.id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );

    // Recompute mergeableState for remaining open/draft PRs targeting baseRef.
    await this.recomputeTargetsOfBase(
      repository,
      outcome.row.baseRef,
      outcome.mergeCommitSha,
      { connection, projectSlug },
    );

    // Cancel active pull_request CI runs for the merged PR (#Q5678) before
    // scheduling default-branch push CI.
    await this.alepha
      .inject(CiOrchestratorService)
      .cancelPullRequestRuns(repository, outcome.row.number, user?.id)
      .catch((error) =>
        this.log.warn("Could not cancel pull_request CI runs on PR merge", {
          repository: repository.id,
          pr: outcome.row.number,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

    // Trigger default-branch push CI pipelines after bare-repo merge (#Q5507).
    await this.alepha
      .inject(CiOrchestratorService)
      .onMerge(
        repository,
        outcome.row.baseRef,
        outcome.baseSha,
        outcome.mergeCommitSha,
        user,
      )
      .catch((error) =>
        this.log.warn("Could not trigger push CI after PR merge", {
          repository: repository.id,
          pr: outcome.row.number,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

    if (outcome.change) {
      await this.prStates.notify(outcome.change);
      if (outcome.landedCommits.length > 0) {
        await this.prStates.pushed({
          connection: outcome.change.connection,
          ref: `refs/heads/${outcome.row.baseRef}`,
          commits: outcome.landedCommits,
        });
      }
    }

    return {
      pullRequest: await this.detailOf(
        repository,
        outcome.row,
        options.baseUrl,
      ),
      mergeCommitSha: outcome.mergeCommitSha,
      strategy,
      branchDeleted: outcome.branchDeleted,
    };
  }

  // ---- push sync & branch deletion hooks ---------------------------------

  /**
   * Called by {@link CodePushRecorder} across ALL accepted `refs/heads/*`
   * updates (including new branches and branch deletions).
   */
  public async syncAfterPush(
    repository: CodeRepository,
    updated: GitRefCommand[],
    user: UserAccountToken | undefined,
  ): Promise<void> {
    const branchCommands = updated.filter((command) =>
      command.ref.startsWith("refs/heads/"),
    );
    if (branchCommands.length === 0) return;

    const connection = await this.connectedConnection(repository);
    const projectSlug = await this.projectSlugOf(repository.projectId);

    for (const command of branchCommands) {
      const branch = command.ref.slice("refs/heads/".length);
      if (command.newId === GitReceivePack.ZERO) {
        await this.onBranchDeleted(repository, branch, user);
        continue;
      }

      // 1. Update open/draft PRs whose headRef matches the pushed branch.
      const headPrs = await this.prs.findMany({
        where: {
          repositoryId: { eq: repository.id },
          headRef: { eq: branch },
          state: { inArray: ["open", "draft"] },
        },
      });
      for (const pr of headPrs) {
        const baseSha = await this.backend.resolve(
          repository.backendRef,
          `refs/heads/${pr.baseRef}`,
        );
        const mergeableState = baseSha
          ? await this.computeMergeableState(
              repository.backendRef,
              baseSha,
              command.newId,
            )
          : pr.mergeableState;
        await this.updatePullRef(
          repository.backendRef,
          pr.number,
          command.newId,
        );
        const authorLogin = await this.loginOf(pr.authorId);
        const change = await this.database.transactional(async () => {
          const updatedRow = await this.prs.updateById(pr.id, {
            headSha: command.newId,
            ...(mergeableState ? { mergeableState } : {}),
          });
          return connection
            ? await this.syncRowInTx(
                repository,
                updatedRow,
                connection,
                projectSlug,
                {
                  event: "pull_request",
                  action: "synchronize",
                  actorId: user?.id,
                  authorLogin,
                },
              )
            : undefined;
        });
        if (change) await this.prStates.notify(change);
        if (baseSha) {
          await this.alepha
            .inject(CiOrchestratorService)
            .onPullRequest(
              repository,
              {
                number: pr.number,
                headRef: pr.headRef,
                baseRef: pr.baseRef,
                headSha: command.newId,
                baseSha,
              },
              user,
            )
            .catch((error) =>
              this.log.warn("Could not trigger pull_request CI on PR push", {
                repository: repository.id,
                pr: pr.number,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
        }
      }

      // 2. Recompute mergeableState for open/draft PRs targeting this branch.
      await this.recomputeTargetsOfBase(repository, branch, command.newId, {
        connection,
        projectSlug,
      });
    }
  }

  /**
   * Auto-closes open/draft pull requests whose head branch was deleted (via
   * git push or via `CodeBrowserService.deleteBranch`).
   */
  public async onBranchDeleted(
    repository: CodeRepository,
    branch: string,
    user: UserAccountToken | undefined,
  ): Promise<void> {
    const openPrs = await this.prs.findMany({
      where: {
        repositoryId: { eq: repository.id },
        headRef: { eq: branch },
        state: { inArray: ["open", "draft"] },
      },
    });
    if (openPrs.length === 0) return;

    const connection = await this.connectedConnection(repository);
    const projectSlug = await this.projectSlugOf(repository.projectId);
    const now = this.dt.nowISOString();

    for (const pr of openPrs) {
      const authorLogin = await this.loginOf(pr.authorId);
      const change = await this.database.transactional(async () => {
        const updated = await this.prs.updateById(pr.id, {
          state: "closed",
          closedAt: now,
        });
        return connection
          ? await this.syncRowInTx(
              repository,
              updated,
              connection,
              projectSlug,
              {
                event: "pull_request",
                action: "closed",
                actorId: user?.id,
                authorLogin,
              },
            )
          : undefined;
      });
      if (change) await this.prStates.notify(change);
      await this.alepha
        .inject(CiOrchestratorService)
        .cancelPullRequestRuns(repository, pr.number, user?.id)
        .catch((error) =>
          this.log.warn(
            "Could not cancel pull_request CI runs on PR branch delete",
            {
              repository: repository.id,
              pr: pr.number,
              error: error instanceof Error ? error.message : String(error),
            },
          ),
        );
    }
  }

  // ---- helpers -----------------------------------------------------------

  /**
   * Compute mergeableState outside a DB transaction:
   * - `"dirty"` when `git merge-tree --write-tree` reports conflicts
   * - `"behind"` when `baseSha` is not an ancestor of `headSha`
   * - `"clean"` otherwise
   */
  public async computeMergeableState(
    backendRef: string,
    baseSha: string,
    headSha: string,
  ): Promise<"clean" | "behind" | "dirty"> {
    const merged = await this.backend.mergeTree(backendRef, baseSha, headSha);
    if (merged.kind === "conflict") return "dirty";
    const ancestor = await this.backend.isAncestor(
      backendRef,
      baseSha,
      headSha,
    );
    if (ancestor.kind === "ok" && !ancestor.value) return "behind";
    return "clean";
  }

  public rollupStatuses(rows: CodeCommitStatusRow[]): {
    checks: PullRequestRow["checks"];
    statuses: Record<string, string>;
    failingChecks: Array<{ id: number; name: string; url?: string }>;
  } {
    const statuses: Record<string, string> = {};
    const failingChecks: Array<{ id: number; name: string; url?: string }> = [];
    let hasFailing = false;
    let hasPending = false;
    for (const row of rows) {
      const mapped =
        row.state === "passing"
          ? "success"
          : row.state === "failing"
            ? "failure"
            : "pending";
      statuses[row.context] = mapped;
      if (row.state === "failing") {
        hasFailing = true;
        failingChecks.push({
          id: this.stableContextId(row.context),
          name: row.context,
          ...(row.targetUrl ? { url: row.targetUrl } : {}),
        });
      } else if (row.state === "pending") {
        hasPending = true;
      }
    }
    const checks: PullRequestRow["checks"] =
      rows.length === 0
        ? "none"
        : hasFailing
          ? "failing"
          : hasPending
            ? "pending"
            : "passing";
    return { checks, statuses, failingChecks: failingChecks.slice(0, 20) };
  }

  public rollupReviews(
    rows: CodePullRequestReviewRow[],
  ): PullRequestRow["review"] {
    const ordered = [...rows].sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
    );
    const latestByReviewer = new Map<
      string,
      "approved" | "changes_requested"
    >();
    for (const row of ordered) {
      if (row.state === "commented") continue;
      const key = row.authorId ?? row.id;
      latestByReviewer.set(key, row.state);
    }
    const verdicts = new Set(latestByReviewer.values());
    if (verdicts.has("changes_requested")) return "changes_requested";
    if (verdicts.has("approved")) return "approved";
    return "none";
  }

  public async connectedConnection(
    repository: CodeRepository,
  ): Promise<ProjectRepository | undefined> {
    const connection = await this.projectRepos.connectionOf(
      repository.projectId,
    );
    if (
      !connection ||
      connection.codeProvider !== "lore" ||
      connection.repositoryId !== repository.id
    ) {
      return undefined;
    }
    return connection;
  }

  protected async recomputeTargetsOfBase(
    repository: CodeRepository,
    baseRef: string,
    baseSha: string,
    preloaded?: {
      connection?: ProjectRepository;
      projectSlug?: string;
    },
  ): Promise<void> {
    const targets = await this.prs.findMany({
      where: {
        repositoryId: { eq: repository.id },
        baseRef: { eq: baseRef },
        state: { inArray: ["open", "draft"] },
      },
    });
    if (targets.length === 0) return;
    const connection = preloaded
      ? preloaded.connection
      : await this.connectedConnection(repository);
    const projectSlug =
      preloaded?.projectSlug ??
      (await this.projectSlugOf(repository.projectId));
    for (const pr of targets) {
      const headSha =
        (await this.backend.resolve(
          repository.backendRef,
          `refs/heads/${pr.headRef}`,
        )) ?? pr.headSha;
      if (!GitBackend.isSha(headSha)) continue;
      const mergeableState = await this.computeMergeableState(
        repository.backendRef,
        baseSha,
        headSha,
      );
      if (mergeableState === pr.mergeableState && headSha === pr.headSha) {
        continue;
      }
      const authorLogin = await this.loginOf(pr.authorId);
      await this.database.transactional(async () => {
        const updated = await this.prs.updateById(pr.id, {
          mergeableState,
          ...(headSha !== pr.headSha ? { headSha } : {}),
        });
        if (connection) {
          await this.syncRowInTx(repository, updated, connection, projectSlug, {
            event: "pull_request",
            action: "synchronize",
            authorLogin,
            silent: true,
          });
        }
      });
    }
  }

  protected async syncRowInTx(
    repository: CodeRepository,
    row: CodePullRequestRow,
    connection: ProjectRepository,
    projectSlug: string,
    meta: {
      event: string;
      action?: string;
      actorId?: string;
      authorLogin?: string;
      silent?: boolean;
      preloadedReviews?: CodePullRequestReviewRow[];
      preloadedStatuses?: CodeCommitStatusRow[];
    },
  ): Promise<PullRequestChange> {
    const [reviewRows, statusRows] = await Promise.all([
      meta.preloadedReviews
        ? Promise.resolve(meta.preloadedReviews)
        : this.reviews.findMany({ where: { pullRequestId: { eq: row.id } } }),
      meta.preloadedStatuses
        ? Promise.resolve(meta.preloadedStatuses)
        : this.statuses.findMany({
            where: {
              repositoryId: { eq: repository.id },
              sha: { eq: row.headSha },
            },
          }),
    ]);
    const statusRollup = this.rollupStatuses(statusRows);
    const reviewRollup = this.rollupReviews(reviewRows);
    return this.prStates.syncNative({
      connection,
      number: row.number,
      title: row.title,
      url: this.urlOf(repository, projectSlug, row.number, connection.baseUrl),
      headRef: row.headRef,
      baseRef: row.baseRef,
      headSha: row.headSha,
      state: row.state,
      checks: statusRollup.checks,
      review: reviewRollup,
      ...(row.mergeableState ? { mergeableState: row.mergeableState } : {}),
      statuses: statusRollup.statuses,
      failingChecks: statusRollup.failingChecks,
      ...(meta.authorLogin ? { authorLogin: meta.authorLogin } : {}),
      ...(row.readyAt ? { readyAt: row.readyAt } : {}),
      ...(row.mergedAt ? { mergedAt: row.mergedAt } : {}),
      closedAt: row.closedAt ?? null,
      event: meta.event,
      ...(meta.action ? { action: meta.action } : {}),
      ...(meta.actorId ? { actorId: meta.actorId } : {}),
      ...(row.body ? { body: row.body } : {}),
      ...(meta.silent ? { silent: true } : {}),
    });
  }

  protected async updatePullRef(
    backendRef: string,
    number: number,
    headSha: string,
  ): Promise<void> {
    await this.backend.updateRef(
      backendRef,
      `refs/pull/${number}/head`,
      headSha,
    );
  }

  protected async assertCommitsAhead(
    backendRef: string,
    baseRef: string,
    baseSha: string,
    headRef: string,
    headSha: string,
  ): Promise<void> {
    if (headSha === baseSha) {
      throw new BadRequestError(
        `Branch "${headRef}" has no commits ahead of "${baseRef}".`,
      );
    }
    const alreadyMerged = await this.backend.isAncestor(
      backendRef,
      headSha,
      baseSha,
    );
    if (alreadyMerged.kind === "ok" && alreadyMerged.value) {
      throw new BadRequestError(
        `Branch "${headRef}" has no commits ahead of "${baseRef}".`,
      );
    }
  }

  protected async assertNoDuplicateOpen(
    repositoryId: number,
    headRef: string,
    baseRef: string,
    excludeId?: string,
  ): Promise<void> {
    const existing = await this.prs.findMany({
      where: {
        repositoryId: { eq: repositoryId },
        headRef: { eq: headRef },
        baseRef: { eq: baseRef },
        state: { inArray: ["open", "draft"] },
      },
      limit: 5,
    });
    const dup = existing.find((row) => row.id !== excludeId);
    if (dup) {
      throw new ConflictError(
        `Pull request #${dup.number} is already open for ${headRef} into ${baseRef}.`,
      );
    }
  }

  protected async refuseJobKey(
    user: UserAccountToken | undefined,
    action: string,
  ): Promise<void> {
    const keys = this.alepha.inject(JobKeyService);
    const key =
      (user ? await keys.scopeOf(user).catch(() => undefined) : undefined) ??
      (await keys.current().catch(() => undefined));
    if (!key) return;
    throw new ForbiddenError(
      `An agent job cannot ${action}: only a member or Lore itself may do that`,
    );
  }

  protected cleanBranchName(raw: string): string {
    const trimmed = raw.trim().replace(/^refs\/heads\//, "");
    if (
      !trimmed ||
      GitBackend.refCandidates(`refs/heads/${trimmed}`).length === 0
    ) {
      throw new BadRequestError(`Invalid branch name "${raw}".`);
    }
    return trimmed;
  }

  protected assertSha(raw: string): string {
    const sha = raw.trim().toLowerCase();
    if (!GitBackend.isSha(sha)) {
      throw new BadRequestError(`Invalid commit sha "${raw}".`);
    }
    return sha;
  }

  protected async findRow(
    repositoryId: number,
    number: number,
  ): Promise<CodePullRequestRow | undefined> {
    return (
      (await this.prs.findOne({
        where: { repositoryId: { eq: repositoryId }, number: { eq: number } },
      })) ?? undefined
    );
  }

  protected async requireRow(
    repository: CodeRepository,
    number: number,
  ): Promise<CodePullRequestRow> {
    const row = await this.findRow(repository.id, number);
    if (!row) {
      throw new NotFoundError(
        `Pull request #${number} not found in ${repository.slug}.`,
      );
    }
    return row;
  }

  protected async projectSlugOf(projectId: number): Promise<string> {
    const project = await this.projects.findById(projectId);
    return project?.slug ?? String(projectId);
  }

  protected urlOf(
    repository: CodeRepository,
    projectSlug: string,
    number: number,
    baseUrl?: string,
  ): string {
    const origin = (
      baseUrl ||
      this.repositories.baseUrl() ||
      "http://localhost"
    ).replace(/\/+$/, "");
    return `${origin}/${projectSlug}/code/${repository.slug}/pulls/${number}`;
  }

  protected async loginOf(userId?: string): Promise<string | undefined> {
    if (!userId) return undefined;
    const user = await this.users.findById(userId);
    if (!user) return undefined;
    return user.username || displayName(user);
  }

  protected async gitPersonFor(
    userId: string | undefined,
    fallbackBackendRef: string | undefined,
    fallbackSha: string | undefined,
    at: number,
  ): Promise<GitPerson> {
    if (userId) {
      const user = await this.users.findById(userId);
      if (user) {
        return {
          name: displayName(user),
          email: user.email || `${user.username || "lore"}@noreply.localhost`,
          at,
        };
      }
    }
    if (fallbackBackendRef && fallbackSha) {
      const commit = await this.backend.commit(fallbackBackendRef, fallbackSha);
      if (commit?.author.name) {
        return {
          name: commit.author.name,
          email: commit.author.email || "lore@noreply.localhost",
          at,
        };
      }
    }
    return { name: "Lore", email: "lore@noreply.localhost", at };
  }

  protected stableContextId(context: string): number {
    let hash = 0;
    for (let i = 0; i < context.length; i++) {
      hash = (hash * 31 + context.charCodeAt(i)) | 0;
    }
    return ((hash >>> 0) % 1_000_000_000) + 1;
  }

  protected async loadAuthors(
    ids: Array<string | undefined>,
  ): Promise<Map<string, CodePullRequestAuthor>> {
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (unique.length === 0) return new Map();
    const rows = await this.users.findMany({
      where: { id: { inArray: unique } },
    });
    return new Map(rows.map((user) => [user.id, this.authorOf(user)]));
  }

  protected authorOf(user: UserEntity): CodePullRequestAuthor {
    return {
      id: user.id,
      name: displayName(user),
      ...(user.username ? { username: user.username } : {}),
      ...(user.picture ? { picture: user.picture } : {}),
    };
  }

  protected statusResource(row: CodeCommitStatusRow): CodeCommitStatus {
    return {
      id: row.id,
      repositoryId: row.repositoryId,
      sha: row.sha,
      context: row.context,
      state: row.state,
      ...(row.description !== undefined
        ? { description: row.description }
        : {}),
      ...(row.targetUrl !== undefined ? { targetUrl: row.targetUrl } : {}),
      ...(row.createdBy !== undefined ? { createdBy: row.createdBy } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  protected reviewResource(
    row: CodePullRequestReviewRow,
    authors: Map<string, CodePullRequestAuthor>,
  ): CodePullRequestReview {
    return {
      id: row.id,
      pullRequestId: row.pullRequestId,
      ...(row.authorId ? { authorId: row.authorId } : {}),
      ...(row.authorId && authors.has(row.authorId)
        ? { author: authors.get(row.authorId) }
        : {}),
      state: row.state,
      ...(row.body !== undefined ? { body: row.body } : {}),
      ...(row.commitSha !== undefined ? { commitSha: row.commitSha } : {}),
      createdAt: row.createdAt,
    };
  }

  protected commentResource(
    row: CodePullRequestCommentRow,
    headSha: string,
    authors: Map<string, CodePullRequestAuthor>,
  ): CodePullRequestComment {
    const outdated = Boolean(
      row.path && row.commitSha && row.commitSha !== headSha,
    );
    return {
      id: row.id,
      pullRequestId: row.pullRequestId,
      ...(row.authorId ? { authorId: row.authorId } : {}),
      ...(row.authorId && authors.has(row.authorId)
        ? { author: authors.get(row.authorId) }
        : {}),
      body: row.body,
      ...(row.parentId ? { parentId: row.parentId } : {}),
      ...(row.path ? { path: row.path } : {}),
      ...(row.side ? { side: row.side } : {}),
      ...(row.line !== undefined ? { line: row.line } : {}),
      ...(row.commitSha ? { commitSha: row.commitSha } : {}),
      ...(row.path ? { outdated } : {}),
      ...(row.resolvedAt ? { resolvedAt: row.resolvedAt } : {}),
      ...(row.resolvedBy ? { resolvedBy: row.resolvedBy } : {}),
      ...(row.resolvedBy && authors.has(row.resolvedBy)
        ? { resolvedByAuthor: authors.get(row.resolvedBy) }
        : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  protected async summarizeMany(
    repository: CodeRepository,
    rows: CodePullRequestRow[],
    baseUrl?: string,
  ): Promise<CodePullRequestSummary[]> {
    if (rows.length === 0) return [];
    const prIds = rows.map((row) => row.id);
    const headShas = [
      ...new Set(rows.map((row) => row.headSha).filter(Boolean)),
    ];
    const [projectSlug, allComments, allReviews, allStatuses, authors] =
      await Promise.all([
        this.projectSlugOf(repository.projectId),
        this.comments.findMany({
          where: { pullRequestId: { inArray: prIds } },
          columns: ["id", "pullRequestId"],
        }),
        this.reviews.findMany({
          where: { pullRequestId: { inArray: prIds } },
        }),
        headShas.length > 0
          ? this.statuses.findMany({
              where: {
                repositoryId: { eq: repository.id },
                sha: { inArray: headShas },
              },
            })
          : [],
        this.loadAuthors(rows.flatMap((row) => [row.authorId, row.mergedBy])),
      ]);

    const commentCounts = new Map<string, number>();
    for (const c of allComments) {
      commentCounts.set(
        c.pullRequestId,
        (commentCounts.get(c.pullRequestId) ?? 0) + 1,
      );
    }
    const reviewsByPr = new Map<string, CodePullRequestReviewRow[]>();
    for (const r of allReviews) {
      const list = reviewsByPr.get(r.pullRequestId) ?? [];
      list.push(r);
      reviewsByPr.set(r.pullRequestId, list);
    }
    const statusesBySha = new Map<string, CodeCommitStatusRow[]>();
    for (const s of allStatuses) {
      const list = statusesBySha.get(s.sha) ?? [];
      list.push(s);
      statusesBySha.set(s.sha, list);
    }

    return rows.map((row) => {
      const statusRollup = this.rollupStatuses(
        statusesBySha.get(row.headSha) ?? [],
      );
      const reviewRollup = this.rollupReviews(reviewsByPr.get(row.id) ?? []);
      return {
        id: row.id,
        projectId: row.projectId,
        repositoryId: row.repositoryId,
        repositorySlug: repository.slug,
        number: row.number,
        title: row.title,
        headRef: row.headRef,
        baseRef: row.baseRef,
        headSha: row.headSha,
        state: row.state,
        checks: statusRollup.checks,
        review: reviewRollup,
        ...(row.mergeableState ? { mergeableState: row.mergeableState } : {}),
        ...(row.mergeStrategy ? { mergeStrategy: row.mergeStrategy } : {}),
        ...(row.mergeCommitSha ? { mergeCommitSha: row.mergeCommitSha } : {}),
        ...(row.authorId ? { authorId: row.authorId } : {}),
        ...(row.authorId && authors.has(row.authorId)
          ? { author: authors.get(row.authorId) }
          : {}),
        ...(row.mergedBy ? { mergedBy: row.mergedBy } : {}),
        ...(row.mergedBy && authors.has(row.mergedBy)
          ? { mergedByAuthor: authors.get(row.mergedBy) }
          : {}),
        commentCount: commentCounts.get(row.id) ?? 0,
        url: this.urlOf(repository, projectSlug, row.number, baseUrl),
        ...(row.readyAt ? { readyAt: row.readyAt } : {}),
        ...(row.mergedAt ? { mergedAt: row.mergedAt } : {}),
        ...(row.closedAt ? { closedAt: row.closedAt } : {}),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
  }

  protected async detailOf(
    repository: CodeRepository,
    row: CodePullRequestRow,
    baseUrl?: string,
    preloaded?: {
      projectSlug?: string;
      authors?: Map<string, CodePullRequestAuthor>;
      emptyRelations?: boolean;
    },
  ): Promise<CodePullRequestDetail> {
    const [projectSlug, commentRows, reviewRows, statusRows] =
      await Promise.all([
        preloaded?.projectSlug !== undefined
          ? Promise.resolve(preloaded.projectSlug)
          : this.projectSlugOf(repository.projectId),
        preloaded?.emptyRelations
          ? Promise.resolve([] as CodePullRequestCommentRow[])
          : this.comments.findMany({
              where: { pullRequestId: { eq: row.id } },
              orderBy: [{ column: "createdAt", direction: "asc" }],
            }),
        preloaded?.emptyRelations
          ? Promise.resolve([] as CodePullRequestReviewRow[])
          : this.reviews.findMany({
              where: { pullRequestId: { eq: row.id } },
              orderBy: [{ column: "createdAt", direction: "asc" }],
            }),
        this.statuses.findMany({
          where: {
            repositoryId: { eq: repository.id },
            sha: { eq: row.headSha },
          },
          orderBy: [{ column: "context", direction: "asc" }],
        }),
      ]);

    const neededAuthorIds = [
      row.authorId,
      row.mergedBy,
      ...commentRows.flatMap((c) => [c.authorId, c.resolvedBy]),
      ...reviewRows.map((r) => r.authorId),
    ];
    const authors =
      preloaded?.authors &&
      neededAuthorIds.every((id) => !id || preloaded.authors!.has(id))
        ? preloaded.authors
        : await this.loadAuthors(neededAuthorIds);
    const statusRollup = this.rollupStatuses(statusRows);
    const reviewRollup = this.rollupReviews(reviewRows);

    return {
      id: row.id,
      projectId: row.projectId,
      repositoryId: row.repositoryId,
      repositorySlug: repository.slug,
      number: row.number,
      title: row.title,
      ...(row.body !== undefined ? { body: row.body } : {}),
      headRef: row.headRef,
      baseRef: row.baseRef,
      headSha: row.headSha,
      state: row.state,
      checks: statusRollup.checks,
      review: reviewRollup,
      ...(row.mergeableState ? { mergeableState: row.mergeableState } : {}),
      ...(row.mergeStrategy ? { mergeStrategy: row.mergeStrategy } : {}),
      ...(row.mergeCommitSha ? { mergeCommitSha: row.mergeCommitSha } : {}),
      ...(row.authorId ? { authorId: row.authorId } : {}),
      ...(row.authorId && authors.has(row.authorId)
        ? { author: authors.get(row.authorId) }
        : {}),
      ...(row.mergedBy ? { mergedBy: row.mergedBy } : {}),
      ...(row.mergedBy && authors.has(row.mergedBy)
        ? { mergedByAuthor: authors.get(row.mergedBy) }
        : {}),
      commentCount: commentRows.length,
      url: this.urlOf(repository, projectSlug, row.number, baseUrl),
      ...(row.readyAt ? { readyAt: row.readyAt } : {}),
      ...(row.mergedAt ? { mergedAt: row.mergedAt } : {}),
      ...(row.closedAt ? { closedAt: row.closedAt } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      comments: commentRows.map((c) =>
        this.commentResource(c, row.headSha, authors),
      ),
      reviews: reviewRows.map((r) => this.reviewResource(r, authors)),
      statuses: statusRows.map((s) => this.statusResource(s)),
      failingChecks: statusRollup.failingChecks,
    };
  }
}
