import {
  chunkList,
  LiveQuestRegistry,
  type RecordedQuestCommits,
} from "@lore/core/api";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { type Quest, quests } from "../entities/quests.ts";

/**
 * Plan's half of live quests (#E154): the commits recorded on each quest, for
 * Ship to match against the shas a push walked and to count what a deployed
 * copy is behind. Registered on the core registry, so Ship never reads a quest
 * row itself.
 *
 * ## Kept per project, read again only where it moved (#Q5350)
 *
 * Every push, every `artifacts/ancestors`, every app page and every
 * `quest_get` asks for every quest of the project with a recorded commit:
 * 3631 rows on project Alepha, read whole on each call, and twice in one push.
 * The answer is kept per project, and each call first reads one row, the
 * count and the newest `updatedAt` of the quests with commits:
 *
 * - **Unchanged, and last read more than {@link SETTLE_MS} after its
 *   newest write**: the kept answer.
 * - **Otherwise**: the quests updated since the previous read, less
 *   {@link SETTLE_MS} (a write stamped before that read whose transaction
 *   committed after it), merged into the kept rows; a quest whose commits
 *   were cleared leaves them. When the count still differs, rows left without a write
 *   (a deleted quest, a project merge, which moves rows untouched), the
 *   project is read again whole.
 * - **Never read, or read again whole**: page by page,
 *   {@link PAGE} rows at a time, so no statement returns more than the
 *   `db.unbounded-read` limit.
 *
 * Concurrent calls for one project share the read in flight, so a push that
 * reaches it through `record` and `keep` at once reads it once.
 *
 * ⚠️ A write that does not stamp `updatedAt` (`touch: false`, a raw
 * statement) and changes `commits`, `completedAt` or `landingAt` without
 * changing the count is not seen until the next write that does. None does
 * today: the `touch: false` writes on quests move a release's intake, a
 * reminder, or a whole project (which changes the count).
 */
export class PlanLiveQuestCommits {
  /**
   * How long a write's transaction may stay open between its `updatedAt`
   * and its commit: how far back a delta read reaches before the previous
   * read, and how long after its newest write a read must have happened for
   * an unchanged stamp to be trusted alone.
   */
  public static readonly SETTLE_MS = 60_000;

  /**
   * Rows per statement on a whole read: the `db.unbounded-read` limit.
   */
  public static readonly PAGE = 1000;

  protected readonly registry = $inject(LiveQuestRegistry);
  protected readonly quests = $repository(quests);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * Maximum number of projects retained in the in-process commit cache
   * (LRU-evicted so long-lived multi-project servers keep memory bounded,
   * #Q5688).
   */
  protected static readonly MAX_KEPT_PROJECTS = 64;

  /**
   * Per project: its quests with commits, by quest id, and the stamp read
   * with them.
   */
  protected readonly kept = new Map<number, KeptCommits>();

  protected keepProject(projectId: number, entry: KeptCommits): void {
    this.kept.delete(projectId);
    while (this.kept.size >= PlanLiveQuestCommits.MAX_KEPT_PROJECTS) {
      const oldest = this.kept.keys().next().value;
      if (oldest === undefined) break;
      this.kept.delete(oldest);
    }
    this.kept.set(projectId, entry);
  }

  /**
   * Per project: the read in flight, shared by concurrent calls.
   */
  protected readonly reading = new Map<
    number,
    Promise<RecordedQuestCommits[]>
  >();

  constructor() {
    this.registry.registerCommits((projectId) => this.recorded(projectId));
    this.registry.registerCommitsMany((projectIds) =>
      this.recordedMany(projectIds),
    );
  }

  /**
   * Batched variant of {@link recorded} across several projects (#Q5543):
   * one grouped stamp read, one delta read for cached projects whose stamp
   * moved (or was not yet settled), and keyset-paged whole reads for projects
   * missing from the cache or out of step with their stamp.
   */
  protected async recordedMany(
    projectIds: readonly number[],
  ): Promise<Map<number, RecordedQuestCommits[]>> {
    const unique = [...new Set(projectIds)];
    const out = new Map<number, RecordedQuestCommits[]>();
    if (unique.length === 0) {
      return out;
    }
    if (unique.length === 1) {
      const projectId = unique[0] as number;
      out.set(projectId, await this.recorded(projectId));
      return out;
    }

    const inFlightIds: number[] = [];
    const batchIds: number[] = [];
    for (const projectId of unique) {
      if (this.reading.has(projectId)) {
        inFlightIds.push(projectId);
      } else {
        batchIds.push(projectId);
      }
    }

    const batchRead =
      batchIds.length > 0 ? this.refreshMany(batchIds) : undefined;
    if (batchRead) {
      for (const projectId of batchIds) {
        const entryRead = batchRead
          .then((map) => map.get(projectId) ?? [])
          .finally(() => {
            if (this.reading.get(projectId) === entryRead) {
              this.reading.delete(projectId);
            }
          });
        entryRead.catch(() => {});
        this.reading.set(projectId, entryRead);
      }
    }

    const [inFlightEntries, batched] = await Promise.all([
      Promise.all(
        inFlightIds.map(
          async (projectId) =>
            [projectId, await this.recorded(projectId)] as const,
        ),
      ),
      batchRead ?? Promise.resolve(new Map<number, RecordedQuestCommits[]>()),
    ]);

    for (const [projectId, list] of inFlightEntries) {
      out.set(projectId, list);
    }
    for (const [projectId, list] of batched) {
      out.set(projectId, [...list]);
    }
    return out;
  }

  /**
   * Refresh several projects in batched reads.
   */
  protected async refreshMany(
    projectIds: readonly number[],
  ): Promise<Map<number, RecordedQuestCommits[]>> {
    const checkedAt = this.dt.nowMillis();
    const settle = PlanLiveQuestCommits.SETTLE_MS;
    const stamps = await this.stampOfMany(projectIds);
    const out = new Map<number, RecordedQuestCommits[]>();
    const needDelta: number[] = [];
    const needAll: number[] = [];

    for (const projectId of projectIds) {
      const stamp = stamps.get(projectId) ?? { count: 0 };
      const kept = this.kept.get(projectId);
      const settled =
        kept !== undefined &&
        (kept.last === undefined || kept.checkedAt - kept.last > settle);
      if (
        kept &&
        settled &&
        kept.count === stamp.count &&
        kept.last === stamp.last
      ) {
        this.keepProject(projectId, kept);
        out.set(projectId, kept.list);
      } else if (kept) {
        needDelta.push(projectId);
      } else if (stamp.count === 0) {
        const empty: KeptCommits = {
          rows: new Map(),
          count: 0,
          checkedAt,
          list: [],
        };
        this.keepProject(projectId, empty);
        out.set(projectId, empty.list);
      } else {
        needAll.push(projectId);
      }
    }

    if (needDelta.length > 0) {
      const minFrom = Math.min(
        ...needDelta.map((id) => (this.kept.get(id)?.checkedAt ?? 0) - settle),
      );
      const caughtUp = await this.readSinceMany(needDelta, minFrom);
      for (const projectId of needDelta) {
        const stamp = stamps.get(projectId) ?? { count: 0 };
        const kept = this.kept.get(projectId);
        if (!caughtUp || !kept || kept.rows.size !== stamp.count) {
          needAll.push(projectId);
          continue;
        }
        kept.count = stamp.count;
        kept.last = stamp.last;
        kept.checkedAt = checkedAt;
        kept.list = [...kept.rows.values()].flatMap((it) => (it ? [it] : []));
        this.keepProject(projectId, kept);
        out.set(projectId, kept.list);
      }
    }

    if (needAll.length > 0) {
      const freshByProject = new Map<number, KeptCommits>(
        needAll.map((projectId) => [
          projectId,
          { rows: new Map(), count: 0, checkedAt, list: [] },
        ]),
      );
      await this.readAllMany(needAll, freshByProject);
      for (const projectId of needAll) {
        const stamp = stamps.get(projectId) ?? { count: 0 };
        const fresh = freshByProject.get(projectId)!;
        fresh.count = stamp.count;
        fresh.last = stamp.last;
        fresh.checkedAt = checkedAt;
        fresh.list = [...fresh.rows.values()].flatMap((it) => (it ? [it] : []));
        this.keepProject(projectId, fresh);
        out.set(projectId, fresh.list);
      }
    }

    return out;
  }

  protected async stampOfMany(
    projectIds: readonly number[],
  ): Promise<Map<number, { count: number; last?: number }>> {
    const out = new Map<number, { count: number; last?: number }>();
    for (const chunk of chunkList(projectIds, 500)) {
      const rows = await this.quests.aggregate({
        select: { projectId: true, updatedAt: { count: true, max: true } },
        where: {
          projectId: { inArray: chunk },
          commits: { isNotNull: true },
        },
        groupBy: ["projectId"],
      });
      for (const row of rows) {
        const count = Number(row.updatedAt.count ?? 0);
        const max = row.updatedAt.max;
        out.set(row.projectId, {
          count,
          ...(count > 0 && max != null
            ? { last: this.dt.of(max as string).valueOf() }
            : {}),
        });
      }
    }
    return out;
  }

  protected async readSinceMany(
    projectIds: readonly number[],
    from: number,
  ): Promise<boolean> {
    const since = this.dt.of(from).toISOString();
    const staged: Array<{
      projectId: number;
      id: number;
      commits: QuestRow["commits"];
      recorded: RecordedQuestCommits | undefined;
    }> = [];
    for (const chunk of chunkList(projectIds, 500)) {
      const rows = await this.quests.findMany({
        where: {
          projectId: { inArray: chunk },
          updatedAt: { gte: since },
        },
        columns: [
          "id",
          "projectId",
          "shortId",
          "commits",
          "completedAt",
          "landingAt",
        ],
        limit: PlanLiveQuestCommits.PAGE,
      });
      if (rows.length >= PlanLiveQuestCommits.PAGE) {
        return false;
      }
      for (const row of rows) {
        staged.push({
          projectId: row.projectId,
          id: row.id,
          commits: row.commits,
          recorded: row.commits == null ? undefined : this.toRecorded(row),
        });
      }
    }
    for (const entry of staged) {
      const kept = this.kept.get(entry.projectId);
      if (!kept) continue;
      if (entry.commits == null) {
        kept.rows.delete(entry.id);
      } else {
        kept.rows.set(entry.id, entry.recorded);
      }
    }
    return true;
  }

  protected async readAllMany(
    projectIds: readonly number[],
    byProject: Map<number, KeptCommits>,
  ): Promise<void> {
    for (const chunk of chunkList(projectIds, 500)) {
      let after: QuestRow["id"] | undefined;
      for (;;) {
        const rows = await this.quests.findMany({
          where: {
            projectId: { inArray: chunk },
            commits: { isNotNull: true },
            ...(after !== undefined ? { id: { gt: after } } : {}),
          },
          columns: [
            "id",
            "projectId",
            "shortId",
            "commits",
            "completedAt",
            "landingAt",
          ],
          orderBy: [{ column: "id", direction: "asc" }],
          limit: PlanLiveQuestCommits.PAGE,
        });
        for (const row of rows) {
          const kept = byProject.get(row.projectId);
          if (kept) {
            kept.rows.set(row.id, this.toRecorded(row));
          }
        }
        if (rows.length < PlanLiveQuestCommits.PAGE) {
          break;
        }
        after = rows[rows.length - 1]?.id;
      }
    }
  }

  /**
   * Every quest of the project with at least one recorded commit. Narrow
   * columns: a project holds thousands of quests and this runs on every push.
   */
  protected async recorded(projectId: number): Promise<RecordedQuestCommits[]> {
    const inFlight = this.reading.get(projectId);
    if (inFlight) {
      return [...(await inFlight)];
    }
    const read = this.refresh(projectId).finally(() => {
      this.reading.delete(projectId);
    });
    this.reading.set(projectId, read);
    return [...(await read)];
  }

  /**
   * The kept answer, brought up to date (see the class's note).
   */
  protected async refresh(projectId: number): Promise<RecordedQuestCommits[]> {
    // Taken before the stamp: a write committed after it is read next time.
    const checkedAt = this.dt.nowMillis();
    const settle = PlanLiveQuestCommits.SETTLE_MS;
    let kept = this.kept.get(projectId);
    // Whether an unchanged stamp will be trusted alone: last read long
    // enough after its newest write that no write stamped before it can
    // still have been open then.
    const settled =
      kept !== undefined &&
      (kept.last === undefined || kept.checkedAt - kept.last > settle);
    let fresh: KeptCommits | undefined;
    // The read the stamp will call for runs beside it, never after it: one
    // database trip, as the single read it replaced was (`mcp-tool-trips.spec`).
    const [stamp, merged] = await Promise.all([
      this.stampOf(projectId),
      !kept
        ? this.readAll(
            projectId,
            (fresh = { rows: new Map(), count: 0, checkedAt, list: [] }),
          ).then(() => true)
        : settled
          ? undefined
          : this.readSince(projectId, kept, kept.checkedAt - settle),
    ]);
    if (
      kept &&
      settled &&
      kept.count === stamp.count &&
      kept.last === stamp.last
    ) {
      return kept.list;
    }
    if (kept) {
      const caughtUp =
        merged ??
        (await this.readSince(projectId, kept, kept.checkedAt - settle));
      if (!caughtUp || kept.rows.size !== stamp.count) {
        kept = undefined;
      }
    }
    if (!kept) {
      if (!fresh) {
        fresh = { rows: new Map(), count: 0, checkedAt, list: [] };
        await this.readAll(projectId, fresh);
      }
      kept = fresh;
    }
    kept.count = stamp.count;
    kept.last = stamp.last;
    kept.checkedAt = checkedAt;
    kept.list = [...kept.rows.values()].flatMap((it) => (it ? [it] : []));
    this.keepProject(projectId, kept);
    return kept.list;
  }

  /**
   * How many quests of the project have commits, and when the newest of them
   * was updated: one row.
   */
  protected async stampOf(
    projectId: number,
  ): Promise<{ count: number; last?: number }> {
    const [row] = await this.quests.aggregate({
      select: { updatedAt: { count: true, max: true } },
      where: {
        projectId: { eq: projectId },
        commits: { isNotNull: true },
      },
    });
    const count = Number(row?.updatedAt.count ?? 0);
    const max = row?.updatedAt.max;
    return {
      count,
      ...(count > 0 && max != null
        ? // An aggregate's `max` comes back in the driver's own format.
          { last: this.dt.of(max as string).valueOf() }
        : {}),
    };
  }

  /**
   * The quests updated since `from` (the previous read, less
   * {@link SETTLE_MS}), merged into the kept rows: whatever their commits
   * now are, so a quest whose commits were cleared leaves them. `false`,
   * with nothing merged, when a page or more moved: the project is read
   * again whole, a page at a time.
   */
  protected async readSince(
    projectId: number,
    kept: KeptCommits,
    from: number,
  ): Promise<boolean> {
    const since = this.dt.of(from).toISOString();
    const rows = await this.quests.findMany({
      where: {
        projectId: { eq: projectId },
        updatedAt: { gte: since },
      },
      columns: ["id", "shortId", "commits", "completedAt", "landingAt"],
      limit: PlanLiveQuestCommits.PAGE,
    });
    if (rows.length >= PlanLiveQuestCommits.PAGE) {
      return false;
    }
    for (const row of rows) {
      if (row.commits == null) {
        kept.rows.delete(row.id);
      } else {
        kept.rows.set(row.id, this.toRecorded(row));
      }
    }
    return true;
  }

  /**
   * Every quest of the project with commits, {@link PAGE} at a time.
   */
  protected async readAll(projectId: number, kept: KeptCommits): Promise<void> {
    let after: QuestRow["id"] | undefined;
    for (;;) {
      const rows = await this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          commits: { isNotNull: true },
          ...(after !== undefined ? { id: { gt: after } } : {}),
        },
        columns: ["id", "shortId", "commits", "completedAt", "landingAt"],
        orderBy: [{ column: "id", direction: "asc" }],
        limit: PlanLiveQuestCommits.PAGE,
      });
      for (const row of rows) {
        kept.rows.set(row.id, this.toRecorded(row));
      }
      if (rows.length < PlanLiveQuestCommits.PAGE) {
        return;
      }
      after = rows[rows.length - 1]?.id;
    }
  }

  /**
   * One quest's recorded commits, or `undefined` when none of them is a sha
   * a push can match (shorter than seven characters).
   */
  protected toRecorded(row: QuestRow): RecordedQuestCommits | undefined {
    const commits = (row.commits ?? []).filter(
      (commit) => commit.sha.length >= 7,
    );
    if (commits.length === 0) {
      return undefined;
    }
    const linkedShas: string[] = [];
    const linkedTo = new Set<number>();
    for (const commit of commits) {
      const named = this.named(commit.message);
      if (named.has(row.shortId)) {
        continue;
      }
      linkedShas.push(commit.sha.toLowerCase());
      // One quest named, or none of them: a message naming several (a fix
      // that cites an older quest) says nothing about which one it is.
      if (named.size === 1) {
        linkedTo.add([...named][0] as number);
      }
    }
    return {
      number: row.shortId,
      shas: commits.map((commit) => commit.sha.toLowerCase()),
      completed: row.completedAt != null,
      ...(row.completedAt ? { completedAt: row.completedAt } : {}),
      ...(row.completedAt && row.landingAt ? { landing: true } : {}),
      ...(linkedShas.length > 0 ? { linkedShas } : {}),
      ...(linkedTo.size > 0 ? { linkedTo: [...linkedTo] } : {}),
    };
  }

  /**
   * The quests a commit message names, `#Q<n>`.
   */
  protected named(message: string | undefined): Set<number> {
    const named = new Set<number>();
    for (const match of (message ?? "").matchAll(/#Q(\d+)\b/g)) {
      named.add(Number(match[1]));
    }
    return named;
  }
}

/**
 * The columns a recorded commit is read from.
 */
type QuestRow = Pick<
  Quest,
  "id" | "shortId" | "commits" | "completedAt" | "landingAt"
>;

/**
 * One project's quests with commits, as last read.
 */
interface KeptCommits {
  /**
   * Every quest with commits, by id: `undefined` for one whose commits are
   * all too short to match, kept so the count still agrees.
   */
  rows: Map<QuestRow["id"], RecordedQuestCommits | undefined>;
  /**
   * The count and newest `updatedAt` read with the rows, and when they were
   * read.
   */
  count: number;
  last?: number;
  checkedAt: number;
  /**
   * The answer, built once per read.
   */
  list: RecordedQuestCommits[];
}
