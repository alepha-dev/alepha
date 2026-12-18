import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, DbConflictError } from "alepha/orm";

import {
  type LandingBatch,
  type LandingBatchStatus,
  landingBatches,
} from "../entities/landingBatches.ts";
import {
  type LandingBatchSource,
  landingBatchSources,
} from "../entities/landingBatchSources.ts";

/**
 * A source as the lander hands it to {@link LandingBatchService.open}.
 */
export interface LandingSourceInput {
  pullRequestId: string;
  headSha: string;
  questIds?: number[];
  epicIds?: number[];
  note?: string;
}

/**
 * A batch with its sources.
 */
export interface LandingBatchWithSources {
  batch: LandingBatch;
  sources: LandingBatchSource[];
}

/**
 * A batch that just ended, as {@link LandingBatchService.onEnd} hears it.
 */
export interface LandingBatchEnd {
  batch: LandingBatch;
  sources: LandingBatchSource[];
  /**
   * The lander gave up on it after its last run (#Q5101): each source's
   * quests get a comment and the `needs-answer` tag.
   */
  flagQuests?: boolean;
}

/**
 * The quests and epics each pull request URL carries: Plan's to answer
 * (core reads no quest), registered with
 * {@link LandingBatchService.registerCarriers}.
 */
export type LandingCarriers = (
  projectId: number,
  urls: string[],
) => Promise<Map<string, { questIds: number[]; epicIds: number[] }>>;

/**
 * The landing batches of a project (#Q5106, epic #E211): the one place that
 * writes `landing_batches` and `landing_batch_sources`.
 *
 * - {@link open} is the claim: one open batch per project, enforced by the
 *   unique index on `openProjectId`, so two isolates opening at once get
 *   one batch and one `undefined`, never two batches.
 * - Only an `open` batch holds its sources ({@link holding}): a batch that
 *   ended frees them for the next one.
 * - {@link skippedAt} is what the lander's readiness reads: a pull request
 *   skipped at its current head sha is not ready again until it moves or a
 *   member clears the skip ({@link clearSkip}).
 * - {@link rerun} counts a landing run, refused past {@link MAX_RUNS}.
 */
export class LandingBatchService {
  /**
   * Landing runs per batch: the first, then two more when its landing pull
   * request stops being mergeable after a run ended (#Q5101, review 26).
   */
  public static readonly MAX_RUNS = 3;

  protected readonly log = $logger();
  protected readonly endListeners: Array<
    (end: LandingBatchEnd) => Promise<void>
  > = [];
  protected carriers?: LandingCarriers;

  protected readonly batches = $repository(landingBatches);
  protected readonly sources = $repository(landingBatchSources);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Heard after a batch ended, once: the lander re-arms its wait, Plan
   * flags the quests of a batch given up on.
   */
  onEnd(listener: (end: LandingBatchEnd) => Promise<void>): void {
    this.endListeners.push(listener);
  }

  /**
   * Plan's answer to which quests and epics a pull request carries.
   */
  registerCarriers(carriers: LandingCarriers): void {
    this.carriers = carriers;
  }

  /**
   * The quests and epics each URL carries, as Plan reads them; empty with
   * no Plan.
   */
  async carriersOf(
    projectId: number,
    urls: string[],
  ): Promise<Map<string, { questIds: number[]; epicIds: number[] }>> {
    if (!this.carriers || urls.length === 0) return new Map();
    return await this.carriers(projectId, urls);
  }

  /**
   * The project's open batch, if any.
   */
  async openOf(projectId: number): Promise<LandingBatch | undefined> {
    return (
      (await this.batches.findOne({
        where: { openProjectId: { eq: projectId } },
      })) ?? undefined
    );
  }

  /**
   * Every open batch, one per project at most: the lander's sweep.
   */
  async openAll(): Promise<LandingBatch[]> {
    return await this.batches.findMany({
      where: { status: { eq: "open" } },
      limit: 500,
    });
  }

  /**
   * One batch by id, with its sources.
   */
  async get(batchId: string): Promise<LandingBatchWithSources | undefined> {
    const batch = await this.batches.findOne({
      where: { id: { eq: batchId } },
    });
    if (!batch) return undefined;
    return { batch, sources: await this.sourcesOf(batchId) };
  }

  /**
   * A batch's sources, in the order they were taken.
   */
  async sourcesOf(batchId: string): Promise<LandingBatchSource[]> {
    return await this.sources.findMany({
      where: { batchId: { eq: batchId } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
      limit: 200,
    });
  }

  /**
   * Sources for several batches at once, in the order they were taken.
   */
  async sourcesOfMany(
    batchIds: string[],
  ): Promise<Map<string, LandingBatchSource[]>> {
    const out = new Map<string, LandingBatchSource[]>();
    const unique = [...new Set(batchIds)];
    if (unique.length === 0) return out;
    const rows = await this.sources.findMany({
      where: { batchId: { inArray: unique } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
      limit: 1000,
    });
    for (const row of rows) {
      const list = out.get(row.batchId) ?? [];
      list.push(row);
      out.set(row.batchId, list);
    }
    return out;
  }

  /**
   * Lightweight source rows for several batches in one query (#Q5393), ordered
   * as taken, for enriching job list rows without per-job lookups.
   */
  async sourcesOfBatches(
    batchIds: string[],
  ): Promise<
    Array<Pick<LandingBatchSource, "batchId" | "pullRequestId" | "outcome">>
  > {
    if (batchIds.length === 0) return [];
    return await this.sources.findMany({
      where: { batchId: { inArray: batchIds } },
      columns: ["batchId", "pullRequestId", "outcome"],
      orderBy: [{ column: "createdAt", direction: "asc" }],
      limit: 500,
    });
  }

  /**
   * The batch whose latest landing run is this job.
   */
  async ofJob(jobId: string): Promise<LandingBatch | undefined> {
    return (
      (await this.batches.findOne({ where: { jobId: { eq: jobId } } })) ??
      undefined
    );
  }

  /**
   * The batch whose landing pull request is this row.
   */
  async ofLandingPullRequest(rowId: string): Promise<LandingBatch | undefined> {
    return (
      (
        await this.batches.findMany({
          where: { landingPullRequestId: { eq: rowId } },
          orderBy: [{ column: "createdAt", direction: "desc" }],
          limit: 1,
        })
      )[0] ?? undefined
    );
  }

  /**
   * Open a batch for the project with these sources: the claim. Answers
   * `undefined` when the project already has an open batch, whoever opened
   * it, without writing anything.
   */
  async open(
    projectId: number,
    sources: LandingSourceInput[],
  ): Promise<LandingBatchWithSources | undefined> {
    let batch: LandingBatch;
    try {
      batch = await this.batches.create({
        projectId,
        status: "open",
        openProjectId: projectId,
        runs: 0,
      });
    } catch (error) {
      if (error instanceof DbConflictError) return undefined;
      throw error;
    }
    const rows: LandingBatchSource[] = [];
    for (const source of sources) {
      rows.push(
        await this.sources.create({
          batchId: batch.id,
          projectId,
          pullRequestId: source.pullRequestId,
          headSha: source.headSha,
          outcome: "taken",
          questIds: source.questIds ?? [],
          epicIds: source.epicIds ?? [],
          ...(source.note ? { note: source.note.slice(0, 2000) } : {}),
        }),
      );
    }
    return { batch, sources: rows };
  }

  /**
   * The open batch holding this pull request row as a source, if any. A
   * batch that ended holds nothing.
   */
  async holding(rowId: string): Promise<LandingBatch | undefined> {
    const taken = await this.sources.findMany({
      where: { pullRequestId: { eq: rowId } },
      columns: ["batchId"],
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit: 20,
    });
    if (taken.length === 0) return undefined;
    return (
      (await this.batches.findOne({
        where: {
          id: { inArray: taken.map((it) => it.batchId) },
          status: { eq: "open" },
        },
      })) ?? undefined
    );
  }

  /**
   * Whether this pull request was skipped at this head sha and nobody
   * cleared the skip since.
   */
  async skippedAt(rowId: string, headSha: string): Promise<boolean> {
    const found = await this.sources.findOne({
      where: {
        pullRequestId: { eq: rowId },
        headSha: { eq: headSha },
        outcome: { eq: "skipped" },
        skippedAt: { isNotNull: true },
      },
    });
    return !!found;
  }

  /**
   * Batch form of {@link skippedAt}: returns the subset of `entries` whose
   * pull request was skipped at its current `headSha` and not cleared since,
   * in one query per chunk instead of one per pull request (#Q5351).
   */
  async skippedPullRequestIds(
    entries: Array<{ id: string; headSha: string }>,
  ): Promise<Set<string>> {
    const skipped = new Set<string>();
    if (entries.length === 0) return skipped;
    const expected = new Map(entries.map((it) => [it.id, it.headSha]));
    const rows = await this.sources.findMany({
      where: {
        pullRequestId: { inArray: [...expected.keys()] },
        outcome: { eq: "skipped" },
        skippedAt: { isNotNull: true },
      },
      columns: ["pullRequestId", "headSha"],
    });
    for (const row of rows) {
      if (expected.get(row.pullRequestId) === row.headSha) {
        skipped.add(row.pullRequestId);
      }
    }
    return skipped;
  }

  /**
   * The latest recorded skip for a pull request (optionally scoped to a head
   * sha, #Q5545): carries the landing job's skip reason even after `clearSkip`
   * clears `skippedAt`.
   */
  async latestSkipOf(
    pullRequestId: string,
    headSha?: string,
  ): Promise<LandingBatchSource | undefined> {
    const rows = await this.sources.findMany({
      where: {
        pullRequestId: { eq: pullRequestId },
        outcome: { eq: "skipped" },
        ...(headSha ? { headSha: { eq: headSha } } : {}),
      },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit: 1,
    });
    return rows[0];
  }

  /**
   * Record a skip on a source of the batch: the landing job's
   * `landing_skip`. Answers the source, or `undefined` when the pull
   * request is not a source of that batch.
   */
  async skip(
    batchId: string,
    rowId: string,
    reason: string,
  ): Promise<LandingBatchSource | undefined> {
    const source = await this.sources.findOne({
      where: { batchId: { eq: batchId }, pullRequestId: { eq: rowId } },
    });
    if (!source) return undefined;
    return await this.sources.updateById(source.id, {
      outcome: "skipped",
      reason: reason.slice(0, 2000),
      skippedAt: this.dateTime.nowISOString(),
    });
  }

  /**
   * Land the PR on a skipped pull request: the skip no longer keeps it out.
   * The source keeps its outcome and reason, as a record.
   */
  async clearSkip(rowId: string): Promise<void> {
    await this.sources.updateMany(
      {
        pullRequestId: { eq: rowId },
        outcome: { eq: "skipped" },
        skippedAt: { isNotNull: true },
      },
      { skippedAt: null as never },
    );
  }

  /**
   * Count one more landing run of the batch, with its job: refused (false)
   * past {@link MAX_RUNS} or once the batch ended. A conditional write on
   * the count it read, so two isolates never both count the same run.
   */
  async rerun(batchId: string, jobId?: string): Promise<boolean> {
    const batch = await this.batches.findOne({
      where: { id: { eq: batchId } },
    });
    if (!batch || batch.status !== "open") return false;
    if (batch.runs >= LandingBatchService.MAX_RUNS) return false;
    const counted = await this.batches.updateMany(
      { id: { eq: batchId }, status: { eq: "open" }, runs: { eq: batch.runs } },
      // The job of the run before is cleared in the same write: until the
      // new run's job is recorded, the batch reads as a start in flight, so
      // a second isolate never judges the ended job and starts again.
      { runs: batch.runs + 1, jobId: (jobId ?? null) as never },
    );
    return counted.length === 1;
  }

  /**
   * Hold an open batch (#Q5118): its landing run found the base branch red
   * on the check that fails. The run that held it is not counted against
   * {@link MAX_RUNS}: the red was not the batch's. Answers the batch held,
   * or `undefined` when it is not open.
   */
  async hold(
    batchId: string,
    reason: string,
  ): Promise<LandingBatch | undefined> {
    const batch = await this.batches.findOne({
      where: { id: { eq: batchId } },
    });
    if (!batch || batch.status !== "open") return undefined;
    const held = await this.batches.updateMany(
      { id: { eq: batchId }, status: { eq: "open" }, runs: { eq: batch.runs } },
      {
        heldAt: batch.heldAt ?? this.dateTime.nowISOString(),
        reason: reason.slice(0, 1000),
        runs: batch.heldAt ? batch.runs : Math.max(batch.runs - 1, 0),
      },
    );
    if (held.length === 0) return undefined;
    return await this.batches.findOne({ where: { id: { eq: batchId } } });
  }

  /**
   * Release a held batch: answers it released, or `undefined` when it was
   * not held (or another isolate released it first, so one caller acts).
   */
  async release(batchId: string): Promise<LandingBatch | undefined> {
    const released = await this.batches.updateMany(
      {
        id: { eq: batchId },
        status: { eq: "open" },
        heldAt: { isNotNull: true },
      },
      { heldAt: null as never, reason: null as never },
    );
    if (released.length === 0) return undefined;
    return await this.batches.findOne({ where: { id: { eq: batchId } } });
  }

  /**
   * The job of the batch's latest run, once it started.
   */
  async setJob(batchId: string, jobId: string): Promise<void> {
    await this.batches.updateById(batchId, { jobId });
  }

  /**
   * The batch's landing pull request, once its job opened it.
   */
  async setLandingPullRequest(batchId: string, rowId: string): Promise<void> {
    await this.batches.updateById(batchId, { landingPullRequestId: rowId });
  }

  /**
   * End an open batch: it frees the claim and its sources. `merged` marks
   * every source not skipped `landed`. Answers the batch as it ended, or
   * `undefined` when it had already ended (a second delivery, another
   * isolate): only one caller acts on an end.
   */
  async end(
    batchId: string,
    status: Exclude<LandingBatchStatus, "open">,
    reason?: string,
    options: { flagQuests?: boolean } = {},
  ): Promise<LandingBatch | undefined> {
    const ended = await this.batches.updateMany(
      { id: { eq: batchId }, status: { eq: "open" } },
      {
        status,
        openProjectId: null as never,
        endedAt: this.dateTime.nowISOString(),
        ...(reason ? { reason: reason.slice(0, 1000) } : {}),
      },
    );
    if (ended.length === 0) return undefined;
    if (status === "merged") {
      await this.sources.updateMany(
        { batchId: { eq: batchId }, outcome: { eq: "taken" } },
        { outcome: "landed" },
      );
    }
    const batch = await this.batches.findOne({
      where: { id: { eq: batchId } },
    });
    if (!batch) return undefined;
    const sources = await this.sourcesOf(batchId);
    for (const listener of this.endListeners) {
      await listener({
        batch,
        sources,
        ...(options.flagQuests ? { flagQuests: true } : {}),
      }).catch((error) =>
        this.log.warn("A landing batch's end not handled", {
          batchId,
          status,
          error,
        }),
      );
    }
    return batch;
  }

  /**
   * Records a diagnostic reason on a batch that was already ended without one
   * (e.g. when a pull-request listener ends the batch during ghost-merge
   * reconciliation before the lander can supply its reason, #Q5533).
   */
  async recordReasonIfEmpty(batchId: string, reason: string): Promise<void> {
    if (!reason) return;
    await this.batches.updateMany(
      { id: { eq: batchId }, reason: { isNull: true } },
      { reason: reason.slice(0, 1000) },
    );
  }

  /**
   * The project's latest batches, newest first: a job page and the
   * project's landing history.
   */
  async recent(projectId: number, limit = 20): Promise<LandingBatch[]> {
    return await this.batches.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit,
    });
  }

  /**
   * Recently merged batches whose `endedAt` falls in `(since, settled)` and
   * that recorded a landing pull request (#Q5359, #Q5364). When `projectIds`
   * is given, queries are scoped and chunked to those projects so a busy
   * project cannot starve quieter ones.
   */
  async recentMerged(
    since: string,
    settled: string,
    options: { limit?: number; projectIds?: number[] } = {},
  ): Promise<LandingBatch[]> {
    const baseWhere = {
      status: { eq: "merged" as const },
      landingPullRequestId: { isNotNull: true },
      endedAt: { gt: since, lt: settled },
    };
    if (options.projectIds) {
      const unique = [...new Set(options.projectIds)];
      if (unique.length === 0) return [];
      return await this.batches.findMany({
        where: { ...baseWhere, projectId: { inArray: unique } },
        orderBy: [{ column: "endedAt", direction: "desc" }],
        limit: options.limit ?? 1000,
      });
    }
    return await this.batches.findMany({
      where: baseWhere,
      orderBy: [{ column: "endedAt", direction: "desc" }],
      limit: options.limit ?? 200,
    });
  }

  /**
   * Job IDs of every landing batch that either landed this pull request as a
   * source or used it as its landing pull request (#Q5445).
   */
  async jobIdsForPullRequest(rowIds: string[]): Promise<string[]> {
    if (rowIds.length === 0) return [];
    const [asLanding, asSources] = await Promise.all([
      this.batches.findMany({
        where: { landingPullRequestId: { inArray: rowIds } },
        columns: ["jobId"],
      }),
      this.sources.findMany({
        where: { pullRequestId: { inArray: rowIds } },
        columns: ["batchId"],
      }),
    ]);
    const sourceBatchIds = [...new Set(asSources.map((it) => it.batchId))];
    const sourceBatches = sourceBatchIds.length
      ? await this.batches.findMany({
          where: { id: { inArray: sourceBatchIds } },
          columns: ["jobId"],
        })
      : [];
    const ids = new Set<string>();
    for (const batch of [...asLanding, ...sourceBatches]) {
      if (batch.jobId) ids.add(batch.jobId);
    }
    return [...ids];
  }
}
