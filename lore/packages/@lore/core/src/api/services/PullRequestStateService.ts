import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  DbConflictError,
  DbEntityNotFoundError,
} from "alepha/orm";
import { ConflictError, NotFoundError } from "alepha/server";

import { landingBatches } from "../entities/landingBatches.ts";
import type {
  ProjectRepository,
  RepositoryKey,
} from "../entities/projectRepositories.ts";
import { type PullRequestRow, pullRequests } from "../entities/pullRequests.ts";
import type { PullRequestRef } from "../schemas/pullRequestRefSchema.ts";
import type { PullRequestState } from "../schemas/pullRequestStateSchema.ts";
import {
  type CodeForgeChecksSnapshot,
  type CodeForgePullRequest,
  CodeForgeRegistry,
} from "./CodeForgeRegistry.ts";
import { GitHubClient } from "./GitHubClient.ts";
import { GitHubText } from "./GitHubText.ts";
import {
  type GitHubWebhookContext,
  GitHubWebhookHandlers,
} from "./GitHubWebhookHandlers.ts";
import { ProjectEvents } from "./ProjectEvents.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";
import { type SourceEvent, SourceRepository } from "./SourceRepository.ts";

/**
 * Input for mirroring a native Lore pull request into `@lore/core`'s
 * `pull_requests` table inside the caller's open database transaction
 * (#Q5442, #E225).
 */
export interface NativePullRequestSync {
  connection: ProjectRepository;
  number: number;
  title: string;
  url: string;
  headRef: string;
  baseRef: string;
  headSha: string;
  state: PullRequestRow["state"];
  checks?: PullRequestRow["checks"];
  review?: PullRequestRow["review"];
  mergeableState?: string;
  statuses?: Record<string, string>;
  failingChecks?: NonNullable<PullRequestRow["failingChecks"]>;
  authorLogin?: string;
  readyAt?: string;
  mergedAt?: string;
  closedAt?: string | null;
  event: string;
  action?: string;
  actorId?: string;
  body?: string;
  silent?: boolean;
}

/**
 * What changed on a pull request with one delivery (#Q4367, #Q4368): the row
 * after, the row before (absent for a pull request first seen), and the
 * delivery's event and action, for the listeners that attach it to quests
 * and raise the project events.
 */
export interface PullRequestChange {
  row: PullRequestRow;
  before?: PullRequestRow;
  event: string;
  action?: string;
  connection: ProjectRepository;
  /**
   * The pull request's body, capped: read for `#Q12`, never kept.
   */
  body?: string;
  /**
   * The Lore user who caused this native change (#Q5442), so Plan attributes
   * `#Q<n>`/`#E<n>` attachments without a GitHub identity lookup.
   */
  actorId?: string;
  /**
   * A backfill at connect (#Q4367): attach, raise nothing (the epic review's
   * answer to item 26).
   */
  silent?: boolean;
}

/**
 * One pull request transition, for the resolver that turns it into a
 * project event (#Q4368).
 */
export interface PullRequestTransition {
  before?: PullRequestRow;
  row: PullRequestRow;
  connection: ProjectRepository;
  action?: string;
  actorId?: string;
}

/**
 * A push to a connected repository, for the commit trail (#Q4367).
 */
export interface PushChange {
  connection: ProjectRepository;
  ref: string;
  commits: Array<{ sha: string; message: string }>;
}

/**
 * The pull requests a check delivery names at its head, and when GitHub last
 * moved the check (#Q5092).
 */
export interface DeliveredHead {
  numbers: number[];
  at?: string;
}

/**
 * A workflow run that ended, for `workflow_run.failed` (#Q4368).
 */
export interface WorkflowRunChange {
  connection: ProjectRepository;
  id: number;
  name: string;
  conclusion: string;
  branch: string;
  url: string;
  headSha: string;
}

/**
 * Pull requests' state from GitHub's deliveries (#Q4367, epic #E177).
 *
 * Registers core's handlers of `pull_request`, `pull_request_review`,
 * `check_suite`, `check_run`, `status`, `workflow_run` and `push`, keeps the
 * `pull_requests` rows, and tells the listeners a package registers
 * ({@link onPullRequest}, {@link onPush}, {@link onWorkflowRun}) what
 * changed: Plan attaches pull requests and commits to quests and raises the
 * project events, without core reading a Plan table.
 *
 * ## The checks rollup
 *
 * For the head sha, from the completed check suites and the latest commit
 * status per context: `failing` if any concluded `failure`, `timed_out`,
 * `cancelled` or `action_required` (or a status `failure`/`error`),
 * `pending` while any is queued or in progress, `passing` when at least one
 * passed, `none` with nothing. A new head sha resets it to `pending`.
 *
 * Every handler is idempotent: a delivery handled twice writes the same row,
 * and a listener sees `before` equal to `row`.
 */
export class PullRequestStateService {
  public static readonly FAILING = [
    "failure",
    "timed_out",
    "cancelled",
    "action_required",
  ];

  protected readonly rows = $repository(pullRequests);
  protected readonly batches = $repository(landingBatches);
  protected readonly sources = $inject(SourceRepository.of(pullRequests));
  protected readonly handlers = $inject(GitHubWebhookHandlers);
  protected readonly text = $inject(GitHubText);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly projectEvents = $inject(ProjectEvents);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly forges = $inject(CodeForgeRegistry);
  protected readonly client = $inject(GitHubClient);
  protected readonly log = $logger();
  protected readonly pullRequestListeners: Array<
    (change: PullRequestChange) => Promise<void>
  > = [];
  protected readonly pushListeners: Array<
    (change: PushChange) => Promise<void>
  > = [];
  protected readonly workflowListeners: Array<
    (change: WorkflowRunChange) => Promise<void>
  > = [];

  onPullRequest(listener: (change: PullRequestChange) => Promise<void>): void {
    this.pullRequestListeners.push(listener);
  }

  onPush(listener: (change: PushChange) => Promise<void>): void {
    this.pushListeners.push(listener);
  }

  onWorkflowRun(listener: (change: WorkflowRunChange) => Promise<void>): void {
    this.workflowListeners.push(listener);
  }

  /**
   * Notifies registered `onWorkflowRun` listeners of a completed workflow or
   * native CI run (#Q5505).
   */
  public async notifyWorkflowRun(change: WorkflowRunChange): Promise<void> {
    for (const listener of this.workflowListeners) await listener(change);
  }

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.handlers.register("pull_request", (context) =>
        this.pullRequest(context),
      );
      this.handlers.register("pull_request_review", (context) =>
        this.review(context),
      );
      this.handlers.register("check_suite", (context) =>
        this.checkSuite(context),
      );
      this.handlers.register("check_run", (context) => this.checkRun(context));
      this.handlers.register("status", (context) => this.status(context));
      this.handlers.register("workflow_run", (context) =>
        this.workflowRun(context),
      );
      this.handlers.register("push", (context) => this.push(context));
      this.repositories.onConnected((row) => this.backfill(row));
    },
  });

  // ---- reads ------------------------------------------------------------

  /**
   * The rows behind a list of recorded URLs, for the project's repository
   * now or under a name it had before a rename. Anything else answers
   * nothing: a bare record stays bare.
   */
  async statesFor(
    projectId: number,
    urls: string[],
  ): Promise<PullRequestState[]> {
    // No pull request URL, no read: most quests record none.
    const some = urls.slice(0, 50);
    if (!some.some((url) => this.repositories.looksLikePullRequest(url))) {
      return [];
    }
    const row = await this.repositories.latestOf(projectId);
    if (!row) return [];
    const wanted = new Map<number, string>();
    for (const url of some) {
      const number = this.repositories.pullRequestNumberOf(row, url);
      if (number !== undefined) wanted.set(number, url);
    }
    if (wanted.size === 0) return [];
    const rows = await this.rows.findMany({
      where: {
        ...this.keyWhere(row),
        number: { inArray: [...wanted.keys()] },
      },
    });
    return rows.map((it) => this.stateOf(it, wanted.get(it.number) ?? it.url));
  }

  /**
   * Which of the recorded URLs name a pull request still open or draft on
   * the project's repository (#Q4691): a completed quest or epic whose pull
   * request has not merged is landing (#Q5099). One read for a whole
   * list, with no cap on the URLs, unlike {@link statesFor}.
   */
  async openOf(projectId: number, urls: string[]): Promise<Set<string>> {
    const open = new Set<string>();
    if (!urls.some((url) => this.repositories.looksLikePullRequest(url))) {
      return open;
    }
    const connection = await this.repositories.latestOf(projectId);
    if (!connection) return open;
    const mine = urls.flatMap((url) => {
      const number = this.repositories.pullRequestNumberOf(connection, url);
      return number === undefined ? [] : [{ url, number }];
    });
    if (mine.length === 0) return open;
    const rows = await this.rows.findMany({
      where: {
        ...this.keyWhere(connection),
        number: { inArray: [...new Set(mine.map((it) => it.number))] },
        state: { inArray: ["open", "draft"] },
      },
    });
    const openNumbers = new Set(rows.map((it) => it.number));
    for (const it of mine) if (openNumbers.has(it.number)) open.add(it.url);
    return open;
  }

  /**
   * The projects holding an open pull request on a job's branch
   * (`lore/...`), for the lander's sweep (#Q4690).
   */
  async openJobBranchProjects(): Promise<number[]> {
    const rows = await this.rows.findMany({
      where: { state: { eq: "open" }, headRef: { startsWith: "lore/" } },
      columns: ["projectId"],
      limit: 1_000,
    });
    return [...new Set(rows.map((it) => it.projectId))];
  }

  /**
   * The pull requests of agent jobs (#Q4369), newest first (`number` desc,
   * #Q5358): `landing_batch` jobs resolve solely to their batch's
   * `landingPullRequestId` from `landing_batches` (never historical
   * `lore/land` rows), while other jobs match their project's connected
   * repository by `pull/<n>/head` number or head branch (`lore/q<n>`,
   * `lore/job-<id>`). A job with no source, or of a project not connected, has
   * none, and costs no read.
   */
  async ofJobs(
    jobs: ReadonlyArray<{
      id: string;
      projectId: number;
      subjectType?: string | null;
      subjectId?: string | null;
      input: { source?: { mode: string; ref?: string; branch?: string } };
    }>,
  ): Promise<Map<string, PullRequestState[]>> {
    const out = new Map<string, PullRequestState[]>();
    const landingJobs: Array<{ job: (typeof jobs)[number]; batchId: string }> =
      [];
    type Wanted = {
      job: (typeof jobs)[number];
      number?: number;
      branch?: string;
    };
    const wanted: Wanted[] = [];

    for (const job of jobs) {
      if (job.subjectType === "landing_batch" && job.subjectId) {
        landingJobs.push({ job, batchId: job.subjectId });
        continue;
      }
      const source = job.input.source;
      if (!source || source.mode === "none") continue;
      const pull = /^(?:pull|merge-requests)\/(\d+)\/head$/.exec(
        source.ref ?? "",
      );
      if (pull) {
        wanted.push({ job, number: Number(pull[1]) });
      } else if (source.branch) {
        wanted.push({ job, branch: source.branch });
      }
    }

    if (landingJobs.length > 0) {
      const batchIds = [...new Set(landingJobs.map((it) => it.batchId))];
      const batchRows = await this.batches.findMany({
        where: { id: { inArray: batchIds } },
        columns: ["id", "projectId", "landingPullRequestId"],
      });
      const batchById = new Map(batchRows.map((row) => [row.id, row]));
      const prIds = [
        ...new Set(
          batchRows.flatMap((row) =>
            row.landingPullRequestId ? [row.landingPullRequestId] : [],
          ),
        ),
      ];
      const prRows = prIds.length
        ? await this.rows.findMany({ where: { id: { inArray: prIds } } })
        : [];
      const prById = new Map(prRows.map((row) => [row.id, row]));
      for (const { job, batchId } of landingJobs) {
        const batch = batchById.get(batchId);
        if (!batch || batch.projectId !== job.projectId) continue;
        const row = batch.landingPullRequestId
          ? prById.get(batch.landingPullRequestId)
          : undefined;
        if (row) {
          out.set(job.id, [this.stateOf(row)]);
        }
      }
    }

    for (const projectId of new Set(wanted.map((it) => it.job.projectId))) {
      const mine = wanted.filter((it) => it.job.projectId === projectId);
      const connection = await this.repositories.latestOf(projectId);
      if (!connection) continue;
      const numbers = [
        ...new Set(
          mine.flatMap((it) => (it.number !== undefined ? [it.number] : [])),
        ),
      ];
      const branches = [
        ...new Set(
          mine.flatMap((it) =>
            it.number === undefined && it.branch ? [it.branch] : [],
          ),
        ),
      ];
      const rows =
        numbers.length === 0 && branches.length === 0
          ? []
          : await this.rows.findMany({
              where: {
                ...this.keyWhere(connection),
                or: [
                  ...(numbers.length ? [{ number: { inArray: numbers } }] : []),
                  ...(branches.length
                    ? [{ headRef: { inArray: branches } }]
                    : []),
                ],
              },
              orderBy: [{ column: "number", direction: "desc" }],
              limit: 200,
            });
      for (const it of mine) {
        const found = rows
          .filter((row) =>
            it.number !== undefined
              ? row.number === it.number
              : row.headRef === it.branch,
          )
          .sort((a, b) => b.number - a.number);
        if (found.length) {
          out.set(
            it.job.id,
            found.map((row) => this.stateOf(row)),
          );
        }
      }
    }
    return out;
  }

  /**
   * A row as the readers show it.
   */
  stateOf(row: PullRequestRow, url = row.url): PullRequestState {
    return {
      url,
      number: row.number,
      title: row.title,
      state: row.state,
      checks: row.checks,
      review: row.review,
      headRef: row.headRef,
      baseRef: row.baseRef,
      ...(row.queued !== undefined ? { queued: row.queued } : {}),
      ...(row.workflows ? { workflows: true } : {}),
      ...(row.authorLogin ? { authorLogin: row.authorLogin } : {}),
      ...(row.mergeableState ? { mergeableState: row.mergeableState } : {}),
      ...(row.failingChecks?.length
        ? { failingChecks: row.failingChecks }
        : {}),
      ...(row.mergedAt ? { mergedAt: row.mergedAt } : {}),
    };
  }

  /**
   * Reads a connected repository's open pull requests and the ones merged
   * in the last 30 days, once, at connect (#Q4367): rows and the trail,
   * with no event.
   */
  async backfill(connection: ProjectRepository): Promise<number> {
    if (connection.codeProvider !== "github") return 0;
    const token = await this.repositories.readToken(connection);
    const repo = { owner: connection.owner, name: connection.name };
    const open = await this.client.listPullRequests(
      token,
      repo,
      { state: "open" },
      100,
    );
    const closed = await this.client.listPullRequests(
      token,
      repo,
      { state: "closed", sort: "updated", direction: "desc" },
      100,
    );
    const since = this.dateTime.nowMillis() - 30 * 24 * 3_600_000;
    const merged = closed.filter((pr) => {
      const at = Date.parse(String(pr?.merged_at ?? ""));
      return Number.isFinite(at) && at >= since;
    });
    let count = 0;
    for (const pr of [...open, ...merged]) {
      const data = this.text.object(pr);
      if (!data) continue;
      if (
        await this.upsertFrom(connection, data, {
          event: "pull_request",
          action: "backfill",
          silent: true,
        })
      ) {
        count++;
      }
    }
    return count;
  }

  /**
   * A repository's identity on its forge (#E208): a bare `repositoryId` is
   * not one, since a GitLab project and a GitHub repository may share a
   * number. A connection and a row are both one.
   */
  keyWhere(key: RepositoryKey) {
    return {
      codeProvider: { eq: key.codeProvider },
      baseUrl: { eq: key.baseUrl },
      repositoryId: { eq: key.repositoryId },
    };
  }

  async byNumber(
    key: RepositoryKey,
    number: number,
  ): Promise<PullRequestRow | undefined> {
    const [row] = await this.rows.findMany({
      where: {
        ...this.keyWhere(key),
        number: { eq: number },
      },
      limit: 1,
    });
    return row;
  }

  async ofProject(
    projectId: number,
    where: { numbers?: number[]; headRefs?: string[] } = {},
  ): Promise<PullRequestRow[]> {
    if (where.numbers && where.numbers.length === 0) return [];
    if (where.headRefs && where.headRefs.length === 0) return [];
    return await this.rows.findMany({
      where: {
        projectId: { eq: projectId },
        ...(where.numbers ? { number: { inArray: where.numbers } } : {}),
        ...(where.headRefs ? { headRef: { inArray: where.headRefs } } : {}),
      },
      limit: 200,
    });
  }

  /**
   * Writes a pull request from its GitHub object, as a delivery or the
   * backfill carries it, and tells the listeners.
   */
  async upsertFrom(
    connection: ProjectRepository,
    data: Record<string, unknown>,
    meta: {
      event: string;
      action?: string;
      silent?: boolean;
    },
  ): Promise<PullRequestRow | undefined> {
    const number = this.text.integer(data.number);
    const externalId = this.text.integer(data.id);
    if (number === undefined || externalId === undefined) return undefined;
    const head = this.text.object(data.head);
    const base = this.text.object(data.base);
    const user = this.text.object(data.user);
    const merged = Boolean(data.merged) || Boolean(data.merged_at);
    const state: PullRequestRow["state"] =
      data.state === "closed"
        ? merged
          ? "merged"
          : "closed"
        : data.draft === true
          ? "draft"
          : "open";
    const headRef = this.headRefOf(connection, head);
    const authorLogin = this.text.text(user?.login, 100);
    const authorExternalId = this.text.integer(user?.id);
    const mergeableState = this.text.text(data.mergeable_state, 20);
    const updatedAt = this.text.text(data.updated_at, 40);
    const mergedAt = this.text.text(data.merged_at, 40);
    const closedAt = this.text.text(data.closed_at, 40);
    const body = this.text.text(data.body, 65_536);
    const pr: CodeForgePullRequest = {
      externalId,
      number,
      title: this.text.text(data.title, 500) ?? `#${number}`,
      url:
        this.text.text(data.html_url, 500) ??
        `https://github.com/${connection.owner}/${connection.name}/pull/${number}`,
      state,
      headRef,
      headSha: this.text.text(head?.sha, 64) ?? "",
      baseRef: this.text.text(base?.ref, 255) ?? "",
      ...(authorLogin ? { authorLogin } : {}),
      ...(authorExternalId !== undefined ? { authorExternalId } : {}),
      ...(mergeableState ? { mergeableState } : {}),
      ...(data.auto_merge ? { autoMerge: true } : {}),
      ...(headRef.includes(":") ? { fork: true } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(mergedAt ? { mergedAt } : {}),
      ...(closedAt ? { closedAt } : {}),
      ...(body ? { body } : {}),
    };
    return await this.upsertFromForge(connection, pr, meta);
  }

  /**
   * Writes a pull request from a forge-neutral {@link CodeForgePullRequest}
   * (#Q5369) and tells the listeners.
   */
  async upsertFromForge(
    connection: ProjectRepository,
    pr: CodeForgePullRequest,
    meta: {
      event: string;
      action?: string;
      silent?: boolean;
    },
  ): Promise<PullRequestRow | undefined> {
    const number = pr.number;
    const externalId = pr.externalId;
    if (!Number.isInteger(number) || !Number.isInteger(externalId)) {
      return undefined;
    }
    const headSha = pr.headSha.slice(0, 64);
    let before = await this.byNumber(connection, number);
    const state: PullRequestRow["state"] = pr.state;
    const mergeable = pr.mergeableState?.slice(0, 20);
    // A fork's branch is `owner:branch` (or `fork:branch`): a fork naming its
    // branch `lore/q12` or `lore/job-<id>` must not pass for the repository's,
    // which attaches quests and jobs by name.
    const headRef =
      pr.fork && !pr.headRef.includes(":")
        ? `fork:${pr.headRef}`.slice(0, 255)
        : pr.headRef.slice(0, 255);
    const fields = {
      projectId: connection.projectId,
      codeProvider: connection.codeProvider,
      baseUrl: connection.baseUrl,
      repositoryId: connection.repositoryId,
      repository: connection.fullPath,
      externalId,
      number,
      title: (pr.title || `#${number}`).slice(0, 500),
      url: (
        pr.url ||
        `${connection.baseUrl}/${connection.owner}/${connection.name}/pull/${number}`
      ).slice(0, 500),
      ...(pr.authorLogin ? { authorLogin: pr.authorLogin.slice(0, 100) } : {}),
      ...(connection.codeProvider === "github" &&
      pr.authorExternalId !== undefined
        ? { authorGithubId: pr.authorExternalId }
        : {}),
      headRef,
      baseRef: pr.baseRef.slice(0, 255),
      state,
      ...(meta.action === "enqueued" ? { queued: true } : {}),
      ...(meta.action === "dequeued" || state !== "open"
        ? { queued: false }
        : {}),
      ...(mergeable && mergeable !== "unknown"
        ? { mergeableState: mergeable }
        : {}),
      ...(pr.checks !== undefined ? { checks: pr.checks } : {}),
      ...(pr.review !== undefined ? { review: pr.review } : {}),
      ...(pr.mergedAt ? { mergedAt: pr.mergedAt.slice(0, 40) } : {}),
      ...(pr.closedAt ? { closedAt: pr.closedAt.slice(0, 40) } : {}),
    };
    const updatedAt = pr.updatedAt?.slice(0, 40);
    // Two deliveries of one second that disagree on the state (#Q5200): a
    // push's payload built while the pull request was a draft, delivered
    // after its `ready_for_review`, would leave it a draft for good. Forges
    // keep no delivery order, so the order of arrival proves nothing: the
    // forge is read again once the row is written.
    const read = meta.action === "refreshed" || meta.action === "backfill";
    const guardMerged = this.protectsMerged(state, meta);
    const tied =
      !read &&
      !meta.silent &&
      before !== undefined &&
      before.state !== state &&
      !(before.state === "merged" && guardMerged) &&
      this.sameSecond(updatedAt, before);
    let row: PullRequestRow | undefined;
    for (let attempt = 0; !row; attempt++) {
      // A silent refresh/backfill that still reads a merged pull request as
      // non-merged on the forge (e.g. a ghost-merged landing PR still open on
      // GitHub) must neither overwrite `state` nor emit a spurious change
      // (#Q5670). Checked inside the loop so a `newHead` retry after another
      // writer transitions the row to `merged` also exits untouched.
      if (before?.state === "merged" && guardMerged && meta.silent) {
        return before;
      }
      // Deliveries are not ordered (#Q5096): a payload older than the row's
      // last word from the forge (a later synchronize, or the check that
      // moved the row, `adoptHead`) never moves its head back, nor its stamp.
      const stale = this.olderThan(updatedAt, before);
      const newHead =
        before !== undefined && !stale && before.headSha !== headSha;
      // A merged pull request never regresses on a `closed` webhook or a
      // forge refresh/backfill (#Q5533, #Q5670): closing a ghost-merged
      // landing pull request on GitHub delivers a `closed` webhook with
      // `merged: false`, and a concurrent refresh may still read `open`.
      // An explicit non-stale `reopened` webhook still writes `open` (#Q5105).
      const mergedProtected = before?.state === "merged" && guardMerged;
      // Nor its state, title, refs, queue or mergeable state (#Q5105): a
      // synchronize from before the merge, delivered after the `closed`,
      // would read the merged row open again. Only what does not depend on
      // order (a requested review) is written. A fresh read from the forge
      // (the lander's refresh, the backfill) is no late delivery: its fields
      // are written, though `adoptHead` stamped the row with a check's time,
      // which a pull request's own may not reach.
      const patch = before
        ? {
            ...(stale && !read
              ? {}
              : mergedProtected
                ? { ...fields, state: "merged" as const }
                : fields),
            ...(stale ? {} : { headSha }),
            ...(updatedAt && !stale ? { githubUpdatedAt: updatedAt } : {}),
            // A draft turned ready (#Q5221): when, for the lander.
            ...((!stale || read) && before.state === "draft" && state === "open"
              ? { readyAt: updatedAt ?? this.dateTime.nowISOString() }
              : {}),
            ...(newHead
              ? {
                  checks: pr.checks ?? ("pending" as const),
                  suites: {},
                  statuses: {},
                  failingChecks: [],
                  workflows: null as never,
                }
              : {}),
            ...(meta.action === "review_requested" && before.review === "none"
              ? { review: "requested" as const }
              : {}),
          }
        : {
            ...fields,
            headSha,
            ...(updatedAt ? { githubUpdatedAt: updatedAt } : {}),
            checks: pr.checks ?? ("pending" as const),
            review:
              pr.review ??
              (meta.action === "review_requested"
                ? ("requested" as const)
                : ("none" as const)),
          };
      // A stale delivery with nothing left to write changes nothing.
      if (before && stale && Object.keys(patch).length === 0) return before;
      if (!before || !newHead) {
        row = await this.write(connection, before, patch, meta);
        break;
      }
      // A new head empties the checks, but only from the head this read
      // (#Q5092): a check that moved the row to this head meanwhile
      // (`adoptHead`) and counted there is kept, the row read again.
      if (attempt >= PullRequestStateService.HEAD_ATTEMPTS) {
        throw new ConflictError(
          `Pull request ${number} kept changing under a ${meta.event} delivery`,
        );
      }
      row = await this.writeIfUnchanged(connection, before, patch, meta);
      if (row) break;
      const id: string = before.id;
      const found: PullRequestRow[] = await this.rows.findMany({
        where: { id: { eq: id } },
        limit: 1,
      });
      before = found[0];
    }
    if (!row) return undefined;
    // Another writer transitioned the row to `merged` while this non-merged
    // write was in flight (#Q5670): do not notify listeners as if this call
    // caused the `merged` transition.
    if (
      state !== "merged" &&
      row.state === "merged" &&
      before?.state !== "merged"
    ) {
      return row;
    }
    // A commit status names no pull request, so one GitHub delivered before
    // the synchronize that moves the row to its head found no row and was
    // dropped (#Q5096): a delivery that moves a row to a head reads that
    // head's statuses once, here, never on a page read.
    if (
      !meta.silent &&
      meta.event === "pull_request" &&
      connection.codeProvider === "github" &&
      row.headSha &&
      row.headSha !== before?.headSha &&
      (row.state === "open" || row.state === "draft")
    ) {
      row = (await this.statusesOf(connection, row)) ?? row;
    }
    const body = pr.body?.slice(0, 65_536);
    await this.notify({
      row,
      ...(before ? { before } : {}),
      event: meta.event,
      ...(meta.action ? { action: meta.action } : {}),
      connection,
      ...(body ? { body } : {}),
      ...(meta.silent ? { silent: true } : {}),
    });
    if (tied) {
      return (await this.reread(connection, row)) ?? row;
    }
    return row;
  }

  /**
   * The forge's own view of a pull request, read now and written as a read
   * (`refreshed`), told to the listeners like a delivery, so the lander sees
   * a draft turned ready (#Q5200, forge-agnostic since #Q5369). Undefined
   * when the forge cannot be read.
   */
  async reread(
    connection: ProjectRepository,
    row: Pick<PullRequestRow, "number">,
  ): Promise<PullRequestRow | undefined> {
    const forge = this.forges.get(connection.codeProvider);
    if (!forge) return undefined;
    let fresh: CodeForgePullRequest | undefined;
    try {
      fresh = await forge.getPullRequest(connection, row.number);
    } catch (error) {
      this.log.info("A pull request not read again from the forge", {
        projectId: connection.projectId,
        codeProvider: connection.codeProvider,
        number: row.number,
        error,
      });
      return undefined;
    }
    if (!fresh || fresh.number !== row.number) {
      return undefined;
    }
    return await this.upsertFromForge(connection, fresh, {
      event: "pull_request",
      action: "refreshed",
    });
  }

  /**
   * Whether a payload stamped `updatedAt` carries the same second as the
   * row's last word from GitHub (#Q5200).
   */
  protected sameSecond(
    updatedAt: string | undefined,
    row: PullRequestRow | undefined,
  ): boolean {
    if (!updatedAt || !row?.githubUpdatedAt) return false;
    const at = Date.parse(updatedAt);
    const known = Date.parse(row.githubUpdatedAt);
    return !Number.isNaN(at) && at === known;
  }

  /**
   * Whether a pull request payload stamped `updatedAt` is older than the
   * row's last word from GitHub (#Q5096). Same second is not older: GitHub
   * stamps to the second, and two events of one second keep their order of
   * arrival.
   */
  protected olderThan(
    updatedAt: string | undefined,
    row: PullRequestRow | undefined,
  ): boolean {
    if (!updatedAt || !row?.githubUpdatedAt) return false;
    const at = Date.parse(updatedAt);
    const known = Date.parse(row.githubUpdatedAt);
    return !Number.isNaN(at) && !Number.isNaN(known) && at < known;
  }

  /**
   * Folds the statuses GitHub holds for the row's head into the row
   * (#Q5096): the latest per context, the list being newest first. A context
   * the row already has came by a delivery since the move, and is kept.
   * Best effort: a failed read leaves the row to its deliveries and the
   * lander's sweep. Answers the row written, or undefined when nothing was.
   */
  protected async statusesOf(
    connection: ProjectRepository,
    read: PullRequestRow,
  ): Promise<PullRequestRow | undefined> {
    let listed: unknown[];
    try {
      const token = await this.repositories.readToken(connection);
      listed = await this.client.listCommitStatuses(
        token,
        { owner: connection.owner, name: connection.name },
        read.headSha,
      );
    } catch (error) {
      this.log.warn("Commit statuses could not be read", {
        repository: `${connection.owner}/${connection.name}`,
        number: read.number,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
    const found: Record<string, string> = {};
    for (const it of listed.slice(0, 200)) {
      const status = this.text.object(it);
      const name = this.text.text(status?.context, 200);
      const state = this.text.text(status?.state, 20);
      if (name && state && !(name in found)) found[name] = state;
    }
    if (Object.keys(found).length === 0) return undefined;
    let row: PullRequestRow | undefined = read;
    for (let attempt = 0; row; attempt++) {
      if (attempt >= PullRequestStateService.HEAD_ATTEMPTS) return undefined;
      if (row.headSha !== read.headSha) return undefined;
      const statuses = { ...found, ...row.statuses };
      const checks = this.rollup(row.suites ?? {}, statuses);
      const updated = await this.writeIfUnchanged(
        connection,
        row,
        { statuses, checks },
        {},
      );
      if (updated) return updated;
      const id: string = row.id;
      const again: PullRequestRow[] = await this.rows.findMany({
        where: { id: { eq: id } },
        limit: 1,
      });
      row = again[0];
    }
    return undefined;
  }

  /**
   * Reads a pull request's checks again from the forge, for its head sha, and
   * writes them on the row (#Q5089, forge-agnostic since #Q5369). Forges
   * without a pull-based check refresh omit `refreshChecks` and return the
   * row unchanged.
   */
  async refreshChecks(
    connection: ProjectRepository,
    row: PullRequestRow,
  ): Promise<PullRequestRow> {
    if (!row.headSha) return row;
    const forge = this.forges.get(connection.codeProvider);
    if (!forge?.refreshChecks) return row;
    let snapshot: CodeForgeChecksSnapshot | undefined;
    try {
      snapshot = await forge.refreshChecks(connection, row.headSha);
    } catch {
      return row;
    }
    // Nothing to read (an installation that predates `checks: read`, or the
    // forge not caught up): the row is no worse kept than emptied.
    if (
      !snapshot ||
      (Object.keys(snapshot.suites).length === 0 &&
        Object.keys(snapshot.statuses).length === 0)
    ) {
      return row;
    }
    const checks = this.rollup(snapshot.suites, snapshot.statuses);
    const patch = {
      suites: snapshot.suites,
      statuses: snapshot.statuses,
      checks,
      failingChecks: snapshot.failingChecks.slice(-20),
    };
    const updated = await this.write(connection, row, patch, {
      action: "refreshed",
    });
    await this.notify({
      row: updated,
      before: row,
      event: "check_suite",
      action: "refreshed",
      connection,
      silent: true,
    });
    return updated;
  }

  /**
   * The rollup of a head's suites and statuses.
   */
  rollup(
    suites: Record<string, string>,
    statuses: Record<string, string>,
  ): PullRequestRow["checks"] {
    const suiteValues = Object.values(suites);
    const statusValues = Object.values(statuses);
    if (suiteValues.length === 0 && statusValues.length === 0) return "none";
    const failing =
      suiteValues.some((it) =>
        PullRequestStateService.FAILING.includes(it.split(":")[1] ?? ""),
      ) || statusValues.some((it) => it === "failure" || it === "error");
    if (failing) return "failing";
    const pending =
      suiteValues.some((it) => it.split(":")[0] !== "completed") ||
      statusValues.some((it) => it === "pending");
    return pending ? "pending" : "passing";
  }

  /**
   * Decides the project event a transition raises (#Q4368): Plan registers
   * it with its event definitions. Absent, rows are written with no event.
   */
  onTransition(
    resolver: (
      transition: PullRequestTransition,
    ) => Promise<SourceEvent | undefined>,
  ): void {
    this.transitions = resolver;
  }

  protected transitions?: (
    transition: PullRequestTransition,
  ) => Promise<SourceEvent | undefined>;

  /**
   * Writes a row, and the event its transition raises in the same guarded
   * batch (`SourceRepository`): the guard is the state the transition read,
   * so a redelivered or repeated delivery writes the state and emits
   * nothing.
   */
  protected async write(
    connection: ProjectRepository,
    before: PullRequestRow | undefined,
    data: Partial<PullRequestRow>,
    meta: { action?: string; silent?: boolean; actorId?: string },
  ): Promise<PullRequestRow> {
    const next = { ...before, ...data } as PullRequestRow;
    const event =
      !meta.silent && this.transitions
        ? await this.transitions({
            before,
            row: next,
            connection,
            ...(meta.action ? { action: meta.action } : {}),
            ...(meta.actorId ? { actorId: meta.actorId } : {}),
          })
        : undefined;
    if (!before) {
      const insert = { id: crypto.randomUUID(), ...data } as PullRequestRow;
      if (!event) {
        try {
          return await this.rows.create(insert);
        } catch (error) {
          if (!(error instanceof DbConflictError)) throw error;
          const raced = await this.byNumber(next, next.number);
          if (!raced) throw error;
          return await this.updateGuarded(raced.id, data, meta);
        }
      }
      try {
        return await this.sources.sourceCreate(
          insert,
          {
            codeProvider: next.codeProvider,
            baseUrl: next.baseUrl,
            repositoryId: next.repositoryId,
            number: next.number,
          },
          event,
        );
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
        const raced = await this.byNumber(next, next.number);
        if (!raced) throw error;
        return await this.updateGuarded(raced.id, data, meta);
      }
    }
    if (!event) return await this.updateGuarded(before.id, data, meta);
    try {
      return await this.sources.sourceUpdate(
        {
          id: before.id,
          state: before.state,
          checks: before.checks,
          review: before.review,
        },
        data,
        event,
      );
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      // Another delivery recorded this transition already: keep the state,
      // raise nothing.
      return await this.updateGuarded(before.id, data, meta);
    }
  }

  /**
   * Whether a non-merged state write must leave an already-`merged` row alone
   * (#Q5533, #Q5670): applies to `closed` webhooks and forge reads
   * (`refreshed` / `backfill` / silent), while leaving explicit `reopened`
   * webhooks able to reopen a same-second delivery (#Q5105).
   */
  protected protectsMerged(
    state: PullRequestRow["state"] | undefined,
    meta: { action?: string; silent?: boolean },
  ): boolean {
    if (state === undefined || state === "merged") return false;
    return (
      state === "closed" ||
      !!meta.silent ||
      meta.action === "refreshed" ||
      meta.action === "backfill"
    );
  }

  /**
   * Updates an existing pull request row without letting a concurrent
   * non-merged write overwrite a row whose DB state has already transitioned
   * to `merged` (#Q5670).
   */
  protected async updateGuarded(
    id: string,
    data: Partial<PullRequestRow>,
    meta: { action?: string; silent?: boolean },
  ): Promise<PullRequestRow> {
    if (!this.protectsMerged(data.state, meta)) {
      return await this.rows.updateById(id, data);
    }
    try {
      return await this.rows.updateOne(
        { id: { eq: id }, state: { ne: "merged" } },
        data,
      );
    } catch (error) {
      if (!(error instanceof DbEntityNotFoundError)) throw error;
      const current = await this.rows.getById(id);
      if (current.state === "merged") {
        if (meta.silent) return current;
        const { state: _ignored, ...rest } = data;
        if (Object.keys(rest).length === 0) return current;
        return await this.rows.updateById(id, rest);
      }
      return await this.rows.updateById(id, data);
    }
  }

  protected headRefOf(
    connection: ProjectRepository,
    head: Record<string, unknown> | undefined,
  ): string {
    const ref = this.text.text(head?.ref, 255) ?? "";
    const repoId = this.text.integer(this.text.object(head?.repo)?.id);
    if (repoId === undefined || repoId === connection.repositoryId) return ref;
    return (
      this.text.text(head?.label, 255) ??
      `${this.text.text(this.text.object(head?.repo)?.full_name, 200) ?? "fork"}:${ref}`
    ).slice(0, 255);
  }

  // ---- handlers -----------------------------------------------------------

  protected async pullRequest(context: GitHubWebhookContext): Promise<void> {
    const data = this.text.object(context.payload.pull_request);
    if (!data || !context.connection) return;
    await this.upsertFrom(context.connection, data, {
      event: context.event,
      ...(context.action ? { action: context.action } : {}),
    });
  }

  protected async review(context: GitHubWebhookContext): Promise<void> {
    const data = this.text.object(context.payload.pull_request);
    const review = this.text.object(context.payload.review);
    if (!data || !review || !context.connection) return;
    if (context.action !== "submitted") return;
    const row = await this.upsertFrom(context.connection, data, {
      event: context.event,
      action: context.action,
    });
    if (!row) return;
    // Only a review by someone with a say on the repository moves the
    // state: anyone may approve a public pull request on GitHub.
    const association = this.text.text(review.author_association, 30) ?? "";
    if (!["OWNER", "MEMBER", "COLLABORATOR"].includes(association)) return;
    const state = (this.text.text(review.state, 30) ?? "").toLowerCase();
    const next =
      state === "approved"
        ? "approved"
        : state === "changes_requested"
          ? "changes_requested"
          : undefined;
    if (!next || row.review === next) return;
    const updated = await this.write(
      context.connection,
      row,
      { review: next },
      { action: "reviewed" },
    );
    await this.notify({
      row: updated,
      before: row,
      event: context.event,
      action: "reviewed",
      connection: context.connection,
    });
  }

  protected async checkSuite(context: GitHubWebhookContext): Promise<void> {
    const suite = this.text.object(context.payload.check_suite);
    if (!suite || !context.connection) return;
    const id = this.text.integer(suite.id);
    const headSha = this.text.text(suite.head_sha, 64);
    if (id === undefined || !headSha) return;
    const value = `${this.text.text(suite.status, 20) ?? "queued"}:${this.text.text(suite.conclusion, 20) ?? ""}`;
    await this.forHead(
      context,
      headSha,
      (row) => ({
        suites: { ...row.suites, [String(id)]: value },
      }),
      this.headOf(suite, headSha, suite.updated_at ?? suite.created_at),
    );
  }

  protected async checkRun(context: GitHubWebhookContext): Promise<void> {
    const run = this.text.object(context.payload.check_run);
    if (!run || !context.connection) return;
    const id = this.text.integer(run.id);
    const headSha = this.text.text(run.head_sha, 64);
    if (id === undefined || !headSha) return;
    const suite = this.text.object(run.check_suite);
    const suiteId = this.text.integer(suite?.id);
    const status = this.text.text(run.status, 20) ?? "queued";
    const conclusion = this.text.text(run.conclusion, 20) ?? "";
    const failing =
      status === "completed" &&
      PullRequestStateService.FAILING.includes(conclusion);
    const name = this.text.text(run.name, 200) ?? `check ${id}`;
    await this.forHead(
      context,
      headSha,
      (row) => {
        // One entry per check name, the latest run's (#Q4695): a re-run, or
        // the same workflow on both `push` and `pull_request`, makes a new
        // run id under the same name. Run ids grow, so a delivery older than
        // the entry already kept for its name changes nothing, and a newer
        // one replaces it, or clears it when it passed. A new head starts
        // from an empty list (`upsertFrom`). Keyed on the bare name, so two
        // checks sharing one across workflows read as one: the rollup, from
        // `suites`, still says failing, and only the named list is short. A
        // passing run leaves no entry, so an older failure delivered after it
        // comes back until the next run of that name.
        const before = row.failingChecks ?? [];
        const stale = before.some((it) => it.name === name && it.id > id);
        const list = stale
          ? [...before]
          : before.filter((it) => it.id !== id && it.name !== name);
        if (failing && !stale) {
          list.push({
            id,
            name,
            ...(this.text.text(run.html_url, 500)
              ? { url: this.text.text(run.html_url, 500) }
              : {}),
          });
        }
        return {
          failingChecks: list.slice(-20),
          // A run's suite is pending until the suite itself completes.
          ...(suiteId !== undefined && !(row.suites ?? {})[String(suiteId)]
            ? {
                suites: {
                  ...row.suites,
                  [String(suiteId)]: "in_progress:",
                },
              }
            : {}),
        };
      },
      this.headOf(
        run,
        headSha,
        run.completed_at ?? run.started_at ?? suite?.updated_at,
      ),
    );
  }

  protected async status(context: GitHubWebhookContext): Promise<void> {
    if (!context.connection) return;
    const sha = this.text.text(context.payload.sha, 64);
    const name = this.text.text(context.payload.context, 200);
    const state = this.text.text(context.payload.state, 20);
    if (!sha || !name || !state) return;
    await this.forHead(context, sha, (row) => ({
      statuses: { ...row.statuses, [name]: state },
    }));
  }

  protected async workflowRun(context: GitHubWebhookContext): Promise<void> {
    const run = this.text.object(context.payload.workflow_run);
    if (!run || !context.connection || context.action !== "completed") return;
    // A fork's run names its own branch, which may be called `main`.
    const headRepo = this.text.integer(
      this.text.object(run.head_repository)?.id,
    );
    if (
      headRepo !== undefined &&
      headRepo !== context.connection.repositoryId
    ) {
      return;
    }
    const id = this.text.integer(run.id);
    if (id === undefined) return;
    const change: WorkflowRunChange = {
      connection: context.connection,
      id,
      name: this.text.text(run.name, 200) ?? `run ${id}`,
      conclusion: this.text.text(run.conclusion, 20) ?? "",
      branch: this.text.text(run.head_branch, 255) ?? "",
      url: this.text.text(run.html_url, 500) ?? "",
      headSha: this.text.text(run.head_sha, 64) ?? "",
    };
    await this.notifyWorkflowRun(change);
  }

  protected async push(context: GitHubWebhookContext): Promise<void> {
    if (!context.connection) return;
    const ref = this.text.text(context.payload.ref, 255) ?? "";
    const raw = Array.isArray(context.payload.commits)
      ? context.payload.commits.slice(0, 100)
      : [];
    const commits = raw.flatMap((it) => {
      const commit = this.text.object(it);
      const sha = this.text.text(commit?.id, 40);
      return sha && /^[0-9a-f]{7,40}$/i.test(sha)
        ? [{ sha, message: this.text.text(commit?.message, 2_000) ?? "" }]
        : [];
    });
    const change = { connection: context.connection, ref, commits };
    for (const listener of this.pushListeners) await listener(change);
  }

  /**
   * Applies a check or status update to every pull request whose head is
   * `sha`, recomputes the rollup, and tells the listeners on a change.
   *
   * Concurrent deliveries for one head (a run of suite B and B's own
   * completion, two suites completing in the same second) each read the row
   * and write `suites`, `statuses` and `failingChecks` whole (#Q5090). So the
   * write holds only while the row is still the one the patch was computed
   * from (`writeIfUnchanged`), and a delivery that finds it moved reads it
   * again and recomputes. No transaction: one guarded statement, on D1 as on
   * Postgres.
   *
   * GitHub does not order deliveries (#Q5092): a check of a new head may be
   * handled before the `synchronize` that moves the row to it. No row has
   * that head yet, so a check delivery naming its pull requests at that head
   * (`head`) moves them there first ({@link adoptHead}), and the
   * `synchronize` that follows finds the head already its own and resets
   * nothing.
   */
  protected async forHead(
    context: GitHubWebhookContext,
    sha: string,
    patch: (row: PullRequestRow) => Partial<PullRequestRow>,
    head?: DeliveredHead,
  ): Promise<void> {
    const connection = context.connection!;
    let rows = await this.heads(connection, sha);
    if (rows.length === 0 && head && head.numbers.length > 0) {
      rows = await this.adoptHead(connection, sha, head);
    }
    for (const read of rows) {
      let row: PullRequestRow | undefined = read;
      for (let attempt = 0; row; attempt++) {
        if (attempt >= PullRequestStateService.HEAD_ATTEMPTS) {
          // Thrown, never dropped: the delivery fails and is retried.
          throw new ConflictError(
            `Pull request ${row.number} kept changing under a ${context.event} delivery`,
          );
        }
        // A new head since the read: this delivery is about the old one.
        if (row.headSha !== sha) break;
        const data = patch(row);
        const next = { ...row, ...data };
        const checks = this.rollup(next.suites ?? {}, next.statuses ?? {});
        const updated = await this.writeIfUnchanged(
          connection,
          row,
          { ...data, checks },
          context.action ? { action: context.action } : {},
        );
        if (updated) {
          await this.notify({
            row: updated,
            before: row,
            event: context.event,
            ...(context.action ? { action: context.action } : {}),
            connection,
          });
          break;
        }
        const id: string = row.id;
        const found: PullRequestRow[] = await this.rows.findMany({
          where: { id: { eq: id } },
          limit: 1,
        });
        row = found[0];
      }
    }
  }

  /**
   * The pull requests a check delivery names at its head, and when GitHub
   * last moved the check (#Q5092): its `pull_requests` entries whose head is
   * the check's own, which GitHub lists only while the pull request's head
   * is that sha.
   */
  protected headOf(
    check: Record<string, unknown>,
    sha: string,
    at: unknown,
  ): DeliveredHead {
    const pulls = Array.isArray(check.pull_requests)
      ? check.pull_requests.slice(0, 20)
      : [];
    const numbers = pulls.flatMap((it) => {
      const pull = this.text.object(it);
      const number = this.text.integer(pull?.number);
      const head = this.text.text(this.text.object(pull?.head)?.sha, 64);
      return number !== undefined && head === sha ? [number] : [];
    });
    const time = this.text.text(at, 40);
    return { numbers, ...(time ? { at: time } : {}) };
  }

  /**
   * Moves the open pull requests a check delivery names to its head, when
   * no row has that head yet (#Q5092): what the `synchronize` still on its
   * way would do, the new head starting from no checks. Only a check newer
   * than the row's own last word from GitHub (`githubUpdatedAt`) moves it:
   * a check of an older head, delivered late, finds the row's later update
   * and leaves it on its head. Answers the rows now at `sha`.
   */
  protected async adoptHead(
    connection: ProjectRepository,
    sha: string,
    head: DeliveredHead,
  ): Promise<PullRequestRow[]> {
    const at = head.at ? Date.parse(head.at) : Number.NaN;
    if (Number.isNaN(at)) return [];
    for (const number of head.numbers) {
      const row = await this.byNumber(connection, number);
      if (!row || row.headSha === sha) continue;
      if (row.state !== "open" && row.state !== "draft") continue;
      const known = row.githubUpdatedAt
        ? Date.parse(row.githubUpdatedAt)
        : Number.NaN;
      if (Number.isNaN(known) || at <= known) continue;
      // Guarded like any check write: a `synchronize` landing first wins,
      // and the read below finds where it left the row.
      const moved = await this.writeIfUnchanged(
        connection,
        row,
        {
          headSha: sha,
          checks: "pending",
          suites: {},
          statuses: {},
          failingChecks: [],
          workflows: null as never,
          // The row's last word from GitHub is now this check: a check of
          // an older head, stamped before it, no longer moves the row.
          githubUpdatedAt: head.at,
        },
        {},
      );
      // A move to a head reads its statuses (#Q5096), here as on a
      // `synchronize`: the one that follows finds the head its own and
      // reads nothing, so a status delivered before both would be lost.
      if (moved) {
        await this.statusesOf(connection, moved);
      }
    }
    return await this.heads(connection, sha);
  }

  /**
   * How many times `forHead` reads a row again that moved under it: each
   * round lets one writer through, so this is about how many deliveries for
   * one head may race (a CI matrix completing at once) before the rest fail
   * and wait for the sweep.
   */
  protected static readonly HEAD_ATTEMPTS = 20;

  /**
   * The pull requests of a repository whose head is `sha`.
   */
  protected async heads(
    key: RepositoryKey,
    sha: string,
  ): Promise<PullRequestRow[]> {
    return await this.rows.findMany({
      where: {
        ...this.keyWhere(key),
        headSha: { eq: sha },
      },
      limit: 20,
    });
  }

  /**
   * Writes `data` onto `before`, and the event its transition raises, only
   * while the row is still `before` (#Q5090): guarded on its `updatedAt`,
   * stamped strictly later, so two writes in one millisecond (or under a
   * paused clock) still tell each other apart. Undefined when the row moved:
   * the caller reads it again. A transition another delivery already
   * recorded moved the row too, so the read that follows sees it and raises
   * nothing.
   */
  protected async writeIfUnchanged(
    connection: ProjectRepository,
    before: PullRequestRow,
    data: Partial<PullRequestRow>,
    meta: { action?: string; silent?: boolean },
  ): Promise<PullRequestRow | undefined> {
    const now = new Date(
      Math.max(this.dateTime.nowMillis(), Date.parse(before.updatedAt) + 1),
    ).toISOString();
    const next = { ...before, ...data } as PullRequestRow;
    const event =
      !meta.silent && this.transitions
        ? await this.transitions({
            before,
            row: next,
            connection,
            ...(meta.action ? { action: meta.action } : {}),
          })
        : undefined;
    // The head too: a synchronize stamped in the same millisecond as the
    // read would otherwise let the old head's checks onto the new one.
    const where = {
      id: { eq: before.id },
      headSha: { eq: before.headSha },
      updatedAt: { eq: before.updatedAt },
      ...(this.protectsMerged(data.state, meta)
        ? { state: { ne: "merged" as const } }
        : {}),
    };
    if (!event) {
      try {
        return await this.rows.updateOne(where, data, { now });
      } catch (error) {
        if (error instanceof DbEntityNotFoundError) return undefined;
        throw error;
      }
    }
    try {
      return await this.sources.sourceUpdate(where, data, event, { now });
    } catch (error) {
      if (error instanceof ConflictError) return undefined;
      throw error;
    }
  }

  /**
   * A push another forge delivered (GitLab's `Push Hook`, #Q4971), told to
   * the same listeners as GitHub's.
   */
  async pushed(change: PushChange): Promise<void> {
    for (const listener of this.pushListeners) await listener(change);
  }

  /**
   * Moves a pull request's review (a GitLab approval, #Q4971), and tells
   * the listeners on a change.
   */
  async reviewed(
    connection: ProjectRepository,
    row: PullRequestRow,
    next: "approved" | "changes_requested" | "none",
    event: string,
  ): Promise<PullRequestRow> {
    if (row.review === next) return row;
    const updated = await this.write(
      connection,
      row,
      { review: next },
      { action: "reviewed" },
    );
    await this.notify({
      row: updated,
      before: row,
      event,
      action: "reviewed",
      connection,
    });
    return updated;
  }

  /**
   * Tells the listeners again of a transition they never acted on: a
   * landing pull request whose merge is written on its row while its batch
   * is still open (#Q5338). Silent, so the lander takes no new decision on
   * it, and `reconciled`, so a reader can tell it from a delivery.
   */
  async retell(
    connection: ProjectRepository,
    row: PullRequestRow,
    before: PullRequestRow,
  ): Promise<void> {
    await this.notify({
      row,
      before,
      event: "pull_request",
      action: "reconciled",
      connection,
      silent: true,
    });
  }

  /**
   * Writes a native Lore pull request into `pull_requests` and emits its
   * transition event inside the caller's open `database.transactional(...)`
   * block (#Q5442, #E225). Zero statuses default to `checks: "none"` (never
   * `"pending"`). Returns the {@link PullRequestChange} so the caller can
   * invoke {@link notify} immediately after the transaction commits.
   */
  async syncNative(input: NativePullRequestSync): Promise<PullRequestChange> {
    const { connection } = input;
    const before = await this.byNumber(connection, input.number);
    const checks: PullRequestRow["checks"] =
      input.checks ?? before?.checks ?? "none";
    const review: PullRequestRow["review"] =
      input.review ?? before?.review ?? "none";
    const data: Partial<PullRequestRow> = {
      projectId: connection.projectId,
      codeProvider: connection.codeProvider,
      baseUrl: connection.baseUrl,
      repositoryId: connection.repositoryId,
      repository: connection.fullPath,
      number: input.number,
      title: (input.title || `#${input.number}`).slice(0, 500),
      url: input.url.slice(0, 500),
      headRef: input.headRef.slice(0, 255),
      baseRef: input.baseRef.slice(0, 255),
      headSha: input.headSha.slice(0, 64),
      state: input.state,
      checks,
      review,
      ...(input.authorLogin !== undefined
        ? { authorLogin: input.authorLogin.slice(0, 100) }
        : {}),
      ...(input.mergeableState !== undefined
        ? { mergeableState: input.mergeableState.slice(0, 20) }
        : {}),
      ...(input.statuses !== undefined ? { statuses: input.statuses } : {}),
      ...(input.failingChecks !== undefined
        ? { failingChecks: input.failingChecks.slice(-20) }
        : {}),
      ...(input.readyAt !== undefined ? { readyAt: input.readyAt } : {}),
      ...(input.mergedAt !== undefined ? { mergedAt: input.mergedAt } : {}),
      ...(input.closedAt !== undefined
        ? { closedAt: input.closedAt as never }
        : {}),
      ...(input.state !== "open" ? { queued: false } : {}),
    };
    const next = {
      ...before,
      ...data,
      ...(input.closedAt === null ? { closedAt: undefined } : {}),
    } as PullRequestRow;
    const event =
      !input.silent && this.transitions
        ? await this.transitions({
            before,
            row: next,
            connection,
            ...(input.action ? { action: input.action } : {}),
            ...(input.actorId ? { actorId: input.actorId } : {}),
          })
        : undefined;
    const row = before
      ? await this.rows.updateById(before.id, data)
      : await this.rows.create({
          id: crypto.randomUUID(),
          ...data,
          suites: {},
          statuses: input.statuses ?? {},
          failingChecks: input.failingChecks?.slice(-20) ?? [],
        } as PullRequestRow);
    if (event) {
      await this.projectEvents.emit({
        projectId: event.projectId,
        name: event.name,
        subjectId: event.subjectId,
        fields: event.fields,
        ...(event.actorId ? { actorId: event.actorId } : {}),
      });
    }
    return {
      row,
      ...(before ? { before } : {}),
      event: input.event,
      ...(input.action ? { action: input.action } : {}),
      connection,
      ...(input.actorId ? { actorId: input.actorId } : {}),
      ...(input.body ? { body: input.body.slice(0, 65_536) } : {}),
      ...(input.silent ? { silent: true } : {}),
    };
  }

  public async notify(change: PullRequestChange): Promise<void> {
    for (const listener of this.pullRequestListeners) await listener(change);
  }

  /**
   * Compact pull request references for the project's connected repository
   * (#Q5696): either the specific `numbers` a body cites (capped at 500), or
   * the 100 most recently updated PRs when populating the `[[` picker.
   */
  public async listRefs(
    projectId: number,
    numbers?: readonly number[],
  ): Promise<PullRequestRef[]> {
    const connection = await this.repositories.latestOf(projectId);
    if (!connection) return [];
    const baseWhere = this.keyWhere(connection);
    const rows =
      numbers !== undefined
        ? await this.findRefsByNumbers(baseWhere, numbers)
        : await this.rows.findMany({
            where: baseWhere,
            orderBy: [{ column: "updatedAt", direction: "desc" }],
            limit: 100,
          });
    return rows.map((row) => this.toRef(row));
  }

  /**
   * One pull request reference by per-repository number for hover previews
   * (#Q5696).
   */
  public async findRefByNumber(
    projectId: number,
    number: number,
  ): Promise<PullRequestRef> {
    const connection = await this.repositories.latestOf(projectId);
    if (!connection) {
      throw new NotFoundError(`Pull request #PR${number} not found`);
    }
    const row = await this.rows.findOne({
      where: {
        ...this.keyWhere(connection),
        number: { eq: number },
      },
    });
    if (!row) {
      throw new NotFoundError(`Pull request #PR${number} not found`);
    }
    return this.toRef(row);
  }

  protected async findRefsByNumbers(
    baseWhere: ReturnType<PullRequestStateService["keyWhere"]>,
    numbers: readonly number[],
  ): Promise<PullRequestRow[]> {
    const valid: number[] = [];
    const seen = new Set<number>();
    for (const n of numbers) {
      if (!Number.isInteger(n) || n < 1 || n > 2_147_483_647 || seen.has(n)) {
        continue;
      }
      seen.add(n);
      valid.push(n);
      if (valid.length >= 500) break;
    }
    if (valid.length === 0) return [];
    return this.rows.findMany({
      where: { ...baseWhere, number: { inArray: valid } },
    });
  }

  protected toRef(row: PullRequestRow): PullRequestRef {
    return {
      number: row.number,
      title: row.title,
      state: row.state,
      checks: row.checks,
      review: row.review,
      headRef: row.headRef,
      baseRef: row.baseRef,
      ...(row.authorLogin ? { authorLogin: row.authorLogin } : {}),
      codeProvider: row.codeProvider,
      url: row.url,
    };
  }
}
