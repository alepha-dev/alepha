import { $repository } from "alepha/orm";

import { type Epic, epics } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { type Release, releases } from "../entities/releases.ts";

/**
 * The columns of a quest that a release's membership and its progress read:
 * what {@link ReleaseContentService.contentsOfMany} selects, and nothing
 * more (#Q5168). A full row carries the description, the objectives and
 * the commits, 2.5 MB over the open releases of a big project, read on
 * every project switch only to be counted.
 */
export type ReleaseQuestTally = Pick<
  Quest,
  "id" | "releaseId" | "epicId" | "acceptedAt" | "completedAt" | "shelvedAt"
>;

/**
 * The scalar columns of a quest read by {@link ReleaseContentService.contentsOf}
 * and its callers (`getReleaseContents`, `renderChangelog`, `progressOf`),
 * leaving heavy text and JSON columns (`description`, `completionMessage`,
 * `objectives`, `commits`, `pullRequests`, `tags`) unloaded (#Q5564).
 */
export type ReleaseQuestRow = Pick<
  Quest,
  | "id"
  | "shortId"
  | "title"
  | "area"
  | "priority"
  | "dependsOn"
  | "epicId"
  | "releaseId"
  | "completedAt"
  | "acceptedAt"
  | "shelvedAt"
  | "draftAt"
  | "completedBy"
>;

/**
 * The scalar columns of an epic read by {@link ReleaseContentService.contentsOf}
 * and its callers (#Q5564).
 */
export type ReleaseEpicRow = Pick<
  Epic,
  "id" | "number" | "title" | "status" | "dependsOn"
>;

export interface ReleaseContents<
  Q extends ReleaseQuestTally = ReleaseQuestRow,
  E extends ReleaseEpicRow = ReleaseEpicRow,
> {
  /**
   * The epics attached to this release, in `number` order.
   */
  epics: E[];
  /**
   * Every quest in the release, each exactly once.
   */
  quests: Q[];
  /**
   * The subset attached DIRECTLY, whose epic is not one of this release's.
   * The loose work: a hotfix, a doc pass, one chore.
   */
  looseQuests: Q[];
  /**
   * In the release, but decided out of scope.
   *
   * Kept OUT of {@link quests} so no denominator counts work that was
   * declined, and returned here rather than dropped so the progress rollup
   * can still report it as its own bucket - the same four-bucket vocabulary
   * `EpicController.computeProgress` uses. A release with six shelved quests
   * should say so; folding them into the untouched remainder would read as
   * work outstanding when it is work declined.
   */
  shelvedQuests: Q[];
}

/**
 * The single answer to "what is in this release".
 *
 * A release contains two overlapping sets: the quests attached to it directly,
 * and the quests of the epics attached to it. Three surfaces need that answer -
 * the progress rollup, the changelog and the release detail page - and
 * **they must never disagree**.
 *
 * That is the whole reason this is a service, and not that the query is hard.
 * The failure mode of inlining it is silent: the progress bar and the
 * changelog end up counting different things and nothing goes red.
 */
export class ReleaseContentService {
  epics = $repository(epics);
  quests = $repository(quests);
  releases = $repository(releases);

  /**
   * The columns of {@link ReleaseQuestTally}, as `findMany` takes them.
   */
  protected static readonly TALLY_COLUMNS: Array<keyof ReleaseQuestTally> = [
    "id",
    "releaseId",
    "epicId",
    "acceptedAt",
    "completedAt",
    "shelvedAt",
  ];

  /**
   * The columns of {@link ReleaseQuestRow}, as `findMany` takes them.
   */
  protected static readonly CONTENT_COLUMNS: Array<keyof ReleaseQuestRow> = [
    "id",
    "shortId",
    "title",
    "area",
    "priority",
    "dependsOn",
    "epicId",
    "releaseId",
    "completedAt",
    "acceptedAt",
    "shelvedAt",
    "draftAt",
    "completedBy",
  ];

  /**
   * The columns of {@link ReleaseEpicRow}, as `findMany` takes them.
   */
  protected static readonly EPIC_COLUMNS: Array<keyof ReleaseEpicRow> = [
    "id",
    "number",
    "title",
    "status",
    "dependsOn",
  ];

  /**
   * {@link contentsOf} for a whole list, in one parallel batch rather than
   * queried per release.
   *
   * The releases page renders every release a project has, and the per-release
   * form would make that 2N round-trips. Neither shape grows with the
   * project's quest count, but N is the number a list page multiplies.
   *
   * Returns a map keyed by release id. A release absent from `releases` is
   * absent from the map; every release present gets an entry, empty or not.
   *
   * ⚠️ Its quests are {@link ReleaseQuestTally} rows, never whole quests:
   * every caller counts them (the release list's progress, the release
   * metrics), and the list runs on every project switch (#Q5168). A caller
   * that needs a quest's title or changelog fields reads {@link contentsOf}.
   */
  async contentsOfMany(
    projectId: number,
    releases: Release[],
  ): Promise<Map<number, ReleaseContents<ReleaseQuestTally>>> {
    const result = new Map<number, ReleaseContents<ReleaseQuestTally>>();
    if (releases.length === 0) return result;

    const releaseIds = [...new Set(releases.map((release) => release.id))];

    // Three reads at once, not one after another (#Q5177): the epic quests
    // name their epics by a subquery on the same releases rather than by
    // the ids the first read returns, so none waits on another.
    //
    // Split direct-release quests and epic-inherited quests into two disjoint
    // reads (#Q4941). The two sets are strictly disjoint because the epic
    // branch requires `releaseId IS NULL`, while the direct branch requires
    // `releaseId IN (...)`.
    const [allEpics, directQuests, epicQuests] = await Promise.all([
      this.epics.findMany({
        where: { releaseId: { inArray: releaseIds } },
        orderBy: [{ column: "number", direction: "asc" }],
      }),
      this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          releaseId: { inArray: releaseIds },
        },
        columns: ReleaseContentService.TALLY_COLUMNS,
      }),
      this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          epicId: {
            inArray: this.epics.subquery(
              { releaseId: { inArray: releaseIds } },
              "id",
            ),
          },
          releaseId: { isNull: true },
        },
        columns: ReleaseContentService.TALLY_COLUMNS,
      }),
    ]);

    const epicsByRelease = new Map<number, Epic[]>();
    for (const epic of allEpics) {
      if (epic.releaseId == null) continue;
      const list = epicsByRelease.get(epic.releaseId) ?? [];
      list.push(epic);
      epicsByRelease.set(epic.releaseId, list);
    }

    const found = [...directQuests, ...epicQuests];

    for (const release of releases) {
      const releaseEpics = epicsByRelease.get(release.id) ?? [];
      const epicIdSet = new Set(releaseEpics.map((epic) => epic.id));
      // The same membership rule as the single query, applied in memory:
      // named directly, or reached through one of THIS release's epics while
      // naming no release of its own.
      const mine = found.filter(
        (quest) =>
          quest.releaseId === release.id ||
          (quest.releaseId == null &&
            quest.epicId != null &&
            epicIdSet.has(quest.epicId)),
      );
      result.set(release.id, this.partition(releaseEpics, epicIdSet, mine));
    }

    return result;
  }

  async contentsOf(release: Release): Promise<ReleaseContents> {
    const attachedEpics = await this.epics.findMany({
      where: { releaseId: { eq: release.id } },
      columns: ReleaseContentService.EPIC_COLUMNS,
      orderBy: [{ column: "number", direction: "asc" }],
    });
    const epicIds = attachedEpics.map((epic) => epic.id);

    // Direct-release quests plus epic-inherited quests (#Q4941), fetched
    // concurrently and projected to scalar columns only (#Q5564).
    //
    // ⚠️ `releaseId: { isNull: true }` on the epic read is what makes an
    // explicit attachment OVERRIDE the epic's: a quest inside one of this
    // release's epics that names a DIFFERENT release belongs to the one it
    // names and is absent from this one entirely, and it also makes the two
    // result sets strictly disjoint so no quest is ever returned twice.
    //
    // ⚠️ No `deletedAt` filter here on purpose: `Repository.withDeletedAt`
    // scopes each `findMany` call automatically.
    const [directQuests, epicQuests] = await Promise.all([
      this.quests.findMany({
        where: {
          projectId: { eq: release.projectId },
          releaseId: { eq: release.id },
        },
        columns: ReleaseContentService.CONTENT_COLUMNS,
      }),
      epicIds.length > 0
        ? this.quests.findMany({
            where: {
              projectId: { eq: release.projectId },
              epicId: { inArray: epicIds },
              releaseId: { isNull: true },
            },
            columns: ReleaseContentService.CONTENT_COLUMNS,
          })
        : Promise.resolve([]),
    ]);

    return this.partition(attachedEpics, new Set(epicIds), [
      ...directQuests,
      ...epicQuests,
    ]);
  }

  /**
   * The four progress buckets over a release's quests, from the ONE source
   * that is correct for this release's state.
   *
   * A released release reads its four FROZEN columns and is never recomputed;
   * an open one is counted live from its contents. One method branching on
   * `releasedAt`, so no caller can accidentally recompute a released one.
   *
   * That is not an optimisation. Completing a quest a month after `0.28.0`
   * shipped must not silently rewrite what `0.28.0` shipped: a released
   * release renders entirely from its own row, frozen changelog and frozen
   * counts, with no live query at all.
   *
   * ⚠️ `shelved` is counted OUTSIDE `total` - see `releases.total`. The
   * untouched remainder is `total - completed - inProgress`, and this is NOT
   * the same denominator as `EpicController.computeProgress`, which counts
   * every quest of the epic including the shelved ones.
   *
   * The three in-total buckets are disjoint, so no fifth count is needed:
   * `shelvedAt` is only ever set on a quest still in `todo` status, so it
   * never coexists with `acceptedAt` or `completedAt`, and `inProgress`
   * excludes both of the others.
   *
   * ⚠️ It lives on this service rather than on `ReleaseController` (where it
   * was written) because the progress metric needs the same answer, and a
   * second copy of it is exactly the silent disagreement this service exists
   * to prevent: two surfaces counting different things with nothing going
   * red.
   */
  progressOf(
    release: Release,
    contents?: ReleaseContents<ReleaseQuestTally>,
  ): { completed: number; inProgress: number; shelved: number; total: number } {
    if (release.releasedAt) {
      return {
        completed: release.completed ?? 0,
        inProgress: release.inProgress ?? 0,
        shelved: release.shelved ?? 0,
        total: release.total ?? 0,
      };
    }

    // An open release with no contents supplied reads as empty rather than
    // throwing: the batched caller only looks up the open ones, so a missing
    // entry means "nothing in it", not "not fetched".
    const quests = contents?.quests ?? [];

    return {
      completed: quests.filter((quest) => quest.completedAt != null).length,
      inProgress: quests.filter(
        (quest) => quest.acceptedAt != null && quest.completedAt == null,
      ).length,
      shelved: contents?.shelvedQuests.length ?? 0,
      total: quests.length,
    };
  }

  /**
   * Shared by both forms above, so the single-release and batched paths can
   * never sort the same rows differently.
   */
  protected partition<Q extends ReleaseQuestTally, E extends ReleaseEpicRow>(
    attachedEpics: E[],
    epicIdSet: Set<number>,
    found: Q[],
  ): ReleaseContents<Q, E> {
    // Split here rather than filtered in SQL: both halves are wanted, and one
    // query answering the whole membership question is the point of this
    // service. `quests` is what every denominator counts.
    const all = found.filter((quest) => quest.shelvedAt == null);
    const shelvedQuests = found.filter((quest) => quest.shelvedAt != null);

    // A quest reachable BOTH ways counts once, as an epic quest. The `or`
    // already returns it once; this partition is where it could be counted
    // twice, so the epic membership is tested first.
    const looseQuests = all.filter(
      (quest) => quest.epicId == null || !epicIdSet.has(quest.epicId),
    );

    return { epics: attachedEpics, quests: all, looseQuests, shelvedQuests };
  }

  /**
   * Every OPEN release of a project with its `completed` / `total`, for the
   * orientation index (`project_context`), in one parallel step (#Q2636).
   *
   * {@link contentsOfMany} reads the releases, then their epics, then the
   * quests those name: three round trips, and every quest row, to count
   * them. This reads the open releases, the project's epic-to-release map
   * and one aggregate of the quests grouped by `(releaseId, epicId)` at
   * once, and applies the same membership rule as the partition: named
   * directly, or reached through one of the release's epics while naming no
   * release of its own; shelved quests are outside `total`, as in
   * {@link progressOf}.
   */
  async openProgressOf(
    projectId: number,
  ): Promise<Array<{ release: Release; completed: number; total: number }>> {
    const [open, epicRows, buckets] = await Promise.all([
      this.releases.findMany({
        where: {
          projectId: { eq: projectId },
          releasedAt: { isNull: true },
        },
      }),
      this.epics.findMany({
        where: {
          projectId: { eq: projectId },
          releaseId: { isNotNull: true },
        },
        columns: ["id", "releaseId"],
      }),
      this.quests.aggregate({
        select: {
          releaseId: true,
          epicId: true,
          id: { count: true },
          completedAt: { count: true },
        },
        where: {
          projectId: { eq: projectId },
          shelvedAt: { isNull: true },
          or: [
            { releaseId: { isNotNull: true } },
            { epicId: { isNotNull: true } },
          ],
        },
        groupBy: ["releaseId", "epicId"],
      }),
    ]);

    const releaseOfEpic = new Map(
      epicRows.map((epic) => [epic.id, epic.releaseId]),
    );
    const totals = new Map<number, { completed: number; total: number }>();
    for (const bucket of buckets) {
      const releaseId =
        bucket.releaseId ??
        (bucket.epicId != null ? releaseOfEpic.get(bucket.epicId) : undefined);
      if (releaseId == null) continue;
      const sum = totals.get(releaseId) ?? { completed: 0, total: 0 };
      sum.completed += bucket.completedAt.count;
      sum.total += bucket.id.count;
      totals.set(releaseId, sum);
    }

    return open.map((release) => ({
      release,
      ...(totals.get(release.id) ?? { completed: 0, total: 0 }),
    }));
  }
}
