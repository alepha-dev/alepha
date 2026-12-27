import { $repository } from "alepha/orm";

import { type Epic, epics } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { type Release, releases } from "../entities/releases.ts";

/**
 * A release's four progress buckets, as {@link ReleaseContentService.progressOf}
 * defines them.
 */
export interface ReleaseProgress {
  completed: number;
  inProgress: number;
  shelved: number;
  total: number;
}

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

/**
 * A quest of a release outside its epics, as {@link ReleaseContentService.outlineOf}
 * lists it.
 */
export type ReleaseLooseQuestRow = Pick<
  Quest,
  "id" | "shortId" | "title" | "area" | "priority" | "completedAt" | "shelvedAt"
>;

/**
 * What a release holds, without its epics' quests: they are two counts.
 */
export interface ReleaseOutline {
  epics: Array<
    Pick<Epic, "id" | "number" | "title" | "status"> & {
      completed: number;
      total: number;
    }
  >;
  /**
   * {@link ReleaseContents.looseQuests}, then the shelved loose ones.
   */
  looseQuests: ReleaseLooseQuestRow[];
}

export interface ReleaseContents<
  Q extends ReleaseQuestRow = ReleaseQuestRow,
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
   * What an open release with nothing in it counts.
   */
  protected static readonly EMPTY: Readonly<
    ReleaseProgress & { recent: number }
  > = { completed: 0, inProgress: 0, shelved: 0, total: 0, recent: 0 };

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
   * {@link progressOf} for a whole list, keyed by release id: every release
   * passed gets an entry, a published one its frozen columns.
   *
   * The open ones are COUNTED IN THE DATABASE (#Q5999), never read quest by
   * quest: the release list runs this on every project page, and an open
   * release of a big project holds over a thousand quests until it is
   * published. A caller that needs a quest's title or changelog fields reads
   * {@link contentsOf}.
   *
   * `recent` counts the release's quests completed since `since`, zero when
   * none is asked.
   */
  async progressOfMany(
    projectId: number,
    releases: Release[],
    options: { since?: string } = {},
  ): Promise<Map<number, ReleaseProgress & { recent: number }>> {
    const open = releases.filter((release) => !release.releasedAt);
    const counted =
      open.length > 0
        ? await this.countQuests(projectId, {
            releaseIds: [...new Set(open.map((release) => release.id))],
            since: options.since,
          })
        : undefined;
    return new Map(
      releases.map((release) => [
        release.id,
        release.releasedAt
          ? { ...this.progressOf(release), recent: 0 }
          : (counted?.get(release.id) ?? { ...ReleaseContentService.EMPTY }),
      ]),
    );
  }

  /**
   * The quests of a project's releases, counted per release in one parallel
   * step: the epic-to-release map, and one aggregate of the quests grouped by
   * `(releaseId, epicId)`. A release with no quest has no entry.
   *
   * The membership rule of {@link contentsOf}, applied to the groups: named
   * directly, or reached through one of the release's epics while naming no
   * release of its own. The buckets are {@link progressOf}'s: shelved quests
   * are outside every other count.
   */
  protected async countQuests(
    projectId: number,
    options: { releaseIds?: number[]; since?: string } = {},
  ): Promise<Map<number, ReleaseProgress & { recent: number }>> {
    const ofReleases = options.releaseIds
      ? { inArray: options.releaseIds }
      : { isNotNull: true as const };
    const [epicRows, groups] = await Promise.all([
      this.epics.findMany({
        where: { projectId: { eq: projectId }, releaseId: ofReleases },
        columns: ["id", "releaseId"],
      }),
      this.quests.aggregate({
        select: {
          releaseId: true,
          epicId: true,
          total: {
            count: { column: "id", where: { shelvedAt: { isNull: true } } },
          },
          completed: {
            count: {
              column: "id",
              where: {
                shelvedAt: { isNull: true },
                completedAt: { isNotNull: true },
              },
            },
          },
          inProgress: {
            count: {
              column: "id",
              where: {
                shelvedAt: { isNull: true },
                acceptedAt: { isNotNull: true },
                completedAt: { isNull: true },
              },
            },
          },
          shelved: {
            count: { column: "id", where: { shelvedAt: { isNotNull: true } } },
          },
          ...(options.since
            ? {
                recent: {
                  count: {
                    column: "id" as const,
                    where: {
                      shelvedAt: { isNull: true as const },
                      completedAt: { gte: options.since },
                    },
                  },
                },
              }
            : {}),
        },
        where: {
          projectId: { eq: projectId },
          or: [
            { releaseId: ofReleases },
            {
              releaseId: { isNull: true },
              // A subquery on the same releases, not the ids of the read
              // beside it, so neither waits on the other (#Q5177).
              epicId: {
                inArray: this.epics.subquery(
                  { projectId: { eq: projectId }, releaseId: ofReleases },
                  "id",
                ),
              },
            },
          ],
        },
        groupBy: ["releaseId", "epicId"],
      }),
    ]);

    const releaseOfEpic = new Map(
      epicRows.map((epic) => [epic.id, epic.releaseId]),
    );
    const counts = new Map<number, ReleaseProgress & { recent: number }>();
    for (const group of groups) {
      const releaseId =
        group.releaseId ??
        (group.epicId != null ? releaseOfEpic.get(group.epicId) : undefined);
      if (releaseId == null) continue;
      const sum = counts.get(releaseId) ?? { ...ReleaseContentService.EMPTY };
      sum.total += group.total.count;
      sum.completed += group.completed.count;
      sum.inProgress += group.inProgress.count;
      sum.shelved += group.shelved.count;
      sum.recent += group.recent?.count ?? 0;
      counts.set(releaseId, sum);
    }
    return counts;
  }

  /**
   * {@link contentsOf} for a reader of the release's shape (`release_get`,
   * #Q6391): the epics with their quests counted in the database, and only the
   * loose quests as rows. An epic's quests are never read, whatever their
   * number.
   *
   * The same membership: a quest of an attached epic that names another
   * release counts nowhere here, one that names this release from an epic
   * that is not attached is loose, and a shelved quest is in no count but
   * listed when it is loose.
   */
  async outlineOf(
    release: Pick<Release, "id" | "projectId">,
  ): Promise<ReleaseOutline> {
    const attached = this.epics.subquery(
      { releaseId: { eq: release.id } },
      "id",
    );
    const [epicRows, groups, looseQuests] = await Promise.all([
      this.epics.findMany({
        where: { releaseId: { eq: release.id } },
        columns: ["id", "number", "title", "status"],
        orderBy: [{ column: "number", direction: "asc" }],
      }),
      this.quests.aggregate({
        select: {
          epicId: true,
          total: { count: { column: "id" } },
          completed: {
            count: {
              column: "id",
              where: { completedAt: { isNotNull: true } },
            },
          },
        },
        where: {
          projectId: { eq: release.projectId },
          epicId: { inArray: attached },
          shelvedAt: { isNull: true },
          or: [
            { releaseId: { eq: release.id } },
            { releaseId: { isNull: true } },
          ],
        },
        groupBy: ["epicId"],
      }),
      this.looseQuestsOf(release),
    ]);
    const counts = new Map(groups.map((group) => [group.epicId, group]));
    return {
      epics: epicRows.map((epic) => ({
        ...epic,
        completed: counts.get(epic.id)?.completed.count ?? 0,
        total: counts.get(epic.id)?.total.count ?? 0,
      })),
      looseQuests,
    };
  }

  /**
   * How many loose quests one statement of {@link looseQuestsOf} reads.
   */
  protected static readonly LOOSE_PAGE = 1000;

  /**
   * The release's loose quests, the shelved ones last, each in creation
   * order. Read a page at a time: nothing bounds how many there are.
   */
  protected async looseQuestsOf(
    release: Pick<Release, "id" | "projectId">,
  ): Promise<ReleaseLooseQuestRow[]> {
    const found: ReleaseLooseQuestRow[] = [];
    let page: ReleaseLooseQuestRow[];
    do {
      page = await this.quests.findMany({
        where: {
          projectId: { eq: release.projectId },
          releaseId: { eq: release.id },
          id: { gt: found.at(-1)?.id ?? 0 },
          or: [
            { epicId: { isNull: true } },
            {
              epicId: {
                notInArray: this.epics.subquery(
                  { releaseId: { eq: release.id } },
                  "id",
                ),
              },
            },
          ],
        },
        columns: [
          "id",
          "shortId",
          "title",
          "area",
          "priority",
          "completedAt",
          "shelvedAt",
        ],
        orderBy: [{ column: "id", direction: "asc" }],
        limit: ReleaseContentService.LOOSE_PAGE,
      });
      found.push(...page);
    } while (page.length === ReleaseContentService.LOOSE_PAGE);
    return [
      ...found.filter((quest) => quest.shelvedAt == null),
      ...found.filter((quest) => quest.shelvedAt != null),
    ];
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
  progressOf(release: Release, contents?: ReleaseContents): ReleaseProgress {
    if (release.releasedAt) {
      return {
        completed: release.completed ?? 0,
        inProgress: release.inProgress ?? 0,
        shelved: release.shelved ?? 0,
        total: release.total ?? 0,
      };
    }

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
   * A release's quests, split into what its page and changelog show.
   */
  protected partition<Q extends ReleaseQuestRow, E extends ReleaseEpicRow>(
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
   * The open releases and {@link countQuests} over the whole project at
   * once, so the counts never wait for the releases' ids.
   */
  async openProgressOf(
    projectId: number,
  ): Promise<Array<{ release: Release; completed: number; total: number }>> {
    const [open, counts] = await Promise.all([
      this.releases.findMany({
        where: {
          projectId: { eq: projectId },
          releasedAt: { isNull: true },
        },
      }),
      this.countQuests(projectId),
    ]);
    return open.map((release) => ({
      release,
      completed: counts.get(release.id)?.completed ?? 0,
      total: counts.get(release.id)?.total ?? 0,
    }));
  }
}
