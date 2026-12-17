import { BoundParameters } from "@lore/core/api";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type Area, areas } from "../entities/areas.ts";
import { quests } from "../entities/quests.ts";

export interface AreaStats extends Area {
  questCount: number;
  openQuestCount: number;
  firstQuestAt?: string;
  lastQuestAt?: string;
}

/**
 * The sole `$repository(areas)` holder, and the single place the merge
 * algorithm lives — `AreaController.renameArea` and
 * `AreaController.mergeAreas` are two doors onto the same room.
 *
 * Auth is deliberately NOT enforced here. Every caller is a controller
 * action that has already run `ProjectSecurityService.assertOwner`; a
 * service that re-checks would need a token it has no business holding.
 */
export class AreaService {
  areas = $repository(areas);
  quests = $repository(quests);
  protected readonly bound = $inject(BoundParameters);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Area count per project, for a batch of projects at once — the Home
   * page's project cards need "how many areas" for every project the
   * viewer belongs to, and none of them can afford a query per row.
   *
   * Aggregated in memory from one `IN` query rather than a per-project
   * `count()`, same reasoning as `listWithStats`. Caller is trusted to
   * have already scoped `projectIds` to what the viewer may see; this
   * returns nothing more sensitive than a number.
   */
  async countByProjectIds(projectIds: number[]): Promise<Map<number, number>> {
    const counts = new Map<number, number>();
    if (projectIds.length === 0) {
      return counts;
    }

    const uniqueIds = [...new Set(projectIds)];
    const rows = await this.bound.collect(uniqueIds, (batch) =>
      this.areas.findMany({
        where: { projectId: { inArray: batch } },
        columns: ["projectId"],
      }),
    );

    for (const row of rows) {
      counts.set(row.projectId, (counts.get(row.projectId) ?? 0) + 1);
    }

    return counts;
  }

  /**
   * Find-or-create by name. This is what keeps "declare a new area by
   * writing a quest" working — `QuestService.createQuest` calls it, so
   * the picker's list and the quests' actual values can never diverge.
   *
   * Returns `undefined` for a blank name: an empty `area` is a valid
   * quest field but must not become a row.
   */
  async ensureArea(projectId: number, name: string): Promise<Area | undefined> {
    const trimmed = name.trim();
    if (!trimmed) {
      return undefined;
    }

    const existing = await this.areas.findOne({
      where: { projectId: { eq: projectId }, name: { eq: trimmed } },
    });
    if (existing) {
      return existing;
    }

    // One statement on a miss, not a read then an insert (#Q2548): two
    // concurrent first uses of a name both miss the read, and the second
    // `create` used to hit the UNIQUE (projectId, name) index after its
    // quest number was spent. `ON CONFLICT DO UPDATE ... RETURNING` hands
    // back the winner's row instead, in the same statement, so no second
    // read can land on a D1 replica that has not seen it. Areas are
    // hard-deleted, so `upsert`'s refusal of a soft-deleted conflict never
    // fires. The cost: the rare conflict bumps that area's `updatedAt`.
    return await this.areas.upsert(
      { projectId, name: trimmed },
      { target: ["projectId", "name"] },
    );
  }

  /**
   * Every area of a project, by name, without the quest aggregate
   * {@link listWithStats} pays for its counts and dates: what an index that
   * shows only names and descriptions reads (`project_context`, #Q2636).
   */
  async list(projectId: number): Promise<Area[]> {
    return await this.areas.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "name", direction: "asc" }],
    });
  }

  /**
   * Every area of a project with its rollup, name-sorted.
   *
   * One query for the areas and one grouped aggregate over `quests` rather
   * than N `count()` round-trips or scanning every quest row into memory
   * (#Q5357).
   */
  async listWithStats(projectId: number): Promise<AreaStats[]> {
    const [rows, aggregates] = await Promise.all([
      this.areas.findMany({
        where: { projectId: { eq: projectId } },
        orderBy: [{ column: "name", direction: "asc" }],
      }),
      this.quests.aggregate({
        select: {
          area: true,
          id: { count: true },
          open: {
            count: {
              column: "id",
              where: {
                completedAt: { isNull: true },
                shelvedAt: { isNull: true },
              },
            },
          },
          createdAt: { min: true, max: true },
        },
        where: { projectId: { eq: projectId }, area: { isNotNull: true } },
        groupBy: ["area"],
      }),
    ]);

    const stats = new Map<
      string,
      {
        questCount: number;
        openQuestCount: number;
        first?: string;
        last?: string;
      }
    >();

    for (const agg of aggregates) {
      if (!agg.area) continue;
      stats.set(agg.area, {
        questCount: agg.id.count,
        openQuestCount: agg.open.count,
        first: agg.createdAt.min
          ? this.toISOString(agg.createdAt.min)
          : undefined,
        last: agg.createdAt.max
          ? this.toISOString(agg.createdAt.max)
          : undefined,
      });
    }

    return rows.map((row) => {
      const s = stats.get(row.name);
      return {
        ...row,
        questCount: s?.questCount ?? 0,
        openQuestCount: s?.openQuestCount ?? 0,
        firstQuestAt: s?.first,
        lastQuestAt: s?.last,
      };
    });
  }

  /**
   * One area of a project with its rollup, aggregating only that area's
   * quests (#Q5357).
   */
  async getWithStats(
    projectId: number,
    areaId: number,
  ): Promise<AreaStats | undefined> {
    const row = await this.areas.findOne({
      where: { id: { eq: areaId }, projectId: { eq: projectId } },
    });
    if (!row) {
      return undefined;
    }

    const [agg] = await this.quests.aggregate({
      select: {
        id: { count: true },
        open: {
          count: {
            column: "id",
            where: {
              completedAt: { isNull: true },
              shelvedAt: { isNull: true },
            },
          },
        },
        createdAt: { min: true, max: true },
      },
      where: { projectId: { eq: projectId }, area: { eq: row.name } },
    });

    return {
      ...row,
      questCount: agg?.id.count ?? 0,
      openQuestCount: agg?.open.count ?? 0,
      firstQuestAt: agg?.createdAt.min
        ? this.toISOString(agg.createdAt.min)
        : undefined,
      lastQuestAt: agg?.createdAt.max
        ? this.toISOString(agg.createdAt.max)
        : undefined,
    };
  }

  /**
   * Rename, or merge when the target name is already taken.
   *
   * The two are one operation from the caller's point of view — this is
   * the "smooth merging" the rework exists for, and the same behaviour
   * Linear's labels and Jira's components have. `merged` tells the UI
   * which happened so it can word the toast honestly.
   */
  async rename(
    areaId: number,
    name: string,
  ): Promise<{ merged: boolean; movedQuests: number; area: Area }> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new BadRequestError("An area name cannot be blank");
    }

    const area = await this.areas.getById(areaId);
    if (area.name === trimmed) {
      return { merged: false, movedQuests: 0, area };
    }

    const target = await this.areas.findOne({
      where: { projectId: { eq: area.projectId }, name: { eq: trimmed } },
    });

    if (target) {
      const { movedQuests } = await this.merge(
        area.projectId,
        [area.id],
        target.id,
      );
      return { merged: true, movedQuests, area: target };
    }

    const movedQuests = await this.moveQuests(
      area.projectId,
      [area.name],
      trimmed,
    );
    const updated = await this.areas.updateById(areaId, { name: trimmed });

    return { merged: false, movedQuests, area: updated };
  }

  /**
   * Move every quest off `sourceIds` onto `targetId`, then drop the
   * source rows.
   *
   * ⚠️ Order is load-bearing. D1 gives no transaction across these two
   * statements, so quests move FIRST: a failure in between leaves an
   * empty source area, which is visible, harmless, and deletable. The
   * reverse order would strand quests on a name with no row and break
   * the `ensureArea` invariant.
   */
  async merge(
    projectId: number,
    sourceIds: number[],
    targetId: number,
  ): Promise<{ movedQuests: number }> {
    if (sourceIds.includes(targetId)) {
      throw new BadRequestError("An area cannot be merged into itself");
    }
    if (sourceIds.length === 0) {
      return { movedQuests: 0 };
    }

    const target = await this.areas.getById(targetId);
    if (target.projectId !== projectId) {
      throw new BadRequestError("Target area belongs to a different project");
    }

    const sources = await this.areas.findMany({
      where: { id: { inArray: sourceIds } },
    });
    if (sources.length !== sourceIds.length) {
      throw new BadRequestError("One or more source areas do not exist");
    }
    for (const source of sources) {
      if (source.projectId !== projectId) {
        throw new BadRequestError("Source area belongs to a different project");
      }
    }

    const movedQuests = await this.moveQuests(
      projectId,
      sources.map((s) => s.name),
      target.name,
    );

    // `areas` carries `deletedAt`, so a plain `deleteMany` only stamps the
    // rows and never reaches a physical DELETE — `force: true` is what makes
    // this a real delete (see `EpicController.deleteEpic` for the same
    // trap). Without it, the source rows keep occupying their
    // `(projectId, name)` slot in `areas_project_id_name_idx` — which has
    // no `WHERE deleted_at IS NULL` clause — so the next `ensureArea` call
    // for that name finds nothing via `findOne` (which does filter
    // `deletedAt`) and tries to `create`, hitting the unique constraint.
    //
    // One statement, not a per-source loop: D1 gives no transaction here
    // (see the order note above), so N statements would mean N
    // partial-failure windows for no benefit — a single `deleteMany`
    // either drops every source row or none of them.
    await this.areas.deleteMany(
      { id: { inArray: sources.map((s) => s.id) } },
      { force: true },
    );

    return { movedQuests };
  }

  /**
   * One `updateMany`, never a per-quest loop. The `renameArea` this
   * replaces issued one round-trip per quest despite `updateMany` being
   * used twenty lines above it in the same controller.
   *
   * `updateMany` already returns the ids it touched, so the count comes
   * from `.length` — a separate `findMany` beforehand would re-scan the
   * exact rows this is about to update just to count them.
   */
  protected async moveQuests(
    projectId: number,
    fromNames: string[],
    toName: string,
  ): Promise<number> {
    const affected = await this.quests.updateMany(
      { projectId: { eq: projectId }, area: { inArray: fromNames } },
      { area: toName },
    );

    return affected.length;
  }

  protected toISOString(value: unknown): string {
    return this.dateTime.of(value as string | Date).toISOString();
  }
}
