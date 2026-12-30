import {
  BotSignatures,
  MAX_REF_NUMBERS,
  parseRefNumbers,
  ProjectSecurityService,
} from "@lore/core/api";
import { prioritySchema } from "@lore/core/schemas";
import { $inject, AlephaError, createPagination, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, type PageQuery, sql } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { epics } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { releases } from "../entities/releases.ts";
import { QUEST_EPIC_NONE } from "../schemas/questEpicFilter.ts";
import {
  QUEST_PRESET_KEYS,
  type QuestPresetKey,
  type QuestPresetQuery,
  type QuestPresets,
  questPresetQuery,
} from "../schemas/questPresets.ts";
import { QUEST_RELEASE_NONE } from "../schemas/questReleaseFilter.ts";
import {
  type QuestResource,
  type QuestStatus,
  questStatusSchema,
} from "../schemas/questResourceSchema.ts";
import { QUEST_STATUSES_WITH_DRAFTS } from "../schemas/questStatusesWithDrafts.ts";
import { OpenQuestScope } from "./OpenQuestScope.ts";
import { PlanLiveQuests } from "./PlanLiveQuests.ts";
import { QuestCommentService } from "./QuestCommentService.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";

/**
 * What `questListWhere` reads of the quest list's query.
 */
export interface QuestListQuery {
  search?: string;
  status?: string;
  statusOp?: "is" | "not";
  releaseId?: string;
  epic?: number;
  epicId?: string;
  area?: string;
  tag?: string;
  tagOp?: "any" | "all" | "none";
  sort?: string;
  assignee?: string;
  priority?: string;
  staleDays?: number;
  completedDays?: number;
}

/**
 * Quest filtering, pagination, presets, questline graph walks, tag lists,
 * refs, and shortId lookup extracted from `QuestController` (#E230, #Q5468).
 */
export class QuestQueryService {
  /**
   * A user id, as the assignee filter takes one (#Q4820).
   */
  protected static readonly UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /**
   * How many numbers one `listQuestRefs` call reads.
   */
  public static readonly MAX_REF_IDS = MAX_REF_NUMBERS;

  /**
   * How many quests `listQuestRefs` answers without `shortIds`.
   */
  public static readonly PICKER_REF_COUNT = 100;

  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);
  protected readonly releases = $repository(releases);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly liveQuests = $inject(PlanLiveQuests);
  protected readonly openQuests = $inject(OpenQuestScope);
  protected readonly questMapper = $inject(QuestResourceMapper);
  protected readonly questComments = $inject(QuestCommentService);
  protected readonly signatures = $inject(BotSignatures);

  /**
   * The `shortId` of one quest of a project, or `undefined` when there is no
   * such row. Ungated helper for callers that already proved membership on
   * `projectId`.
   */
  public async shortIdOf(
    projectId: number,
    id: number,
  ): Promise<number | undefined> {
    const rows = await this.quests.findMany({
      where: { id: { eq: id }, projectId: { eq: projectId } },
      columns: ["shortId"],
      limit: 1,
    });
    return rows[0]?.shortId;
  }

  /**
   * Paginated, filtered quest listing with optional live-deployment enrichment,
   * and the reason of each held quest: a comment, behind the same `quest:read`
   * as the list.
   */
  public async getQuests(
    projectId: number,
    query: PageQuery &
      QuestListQuery & {
        offset?: number;
        live?: string;
        withLive?: boolean;
      },
    user: UserAccountToken | undefined,
  ) {
    const where = await this.questListWhere(projectId, query, user?.id);

    query.sort ??= "-updatedAt";

    const {
      offset,
      live: askedLive,
      withLive: askedWithLive,
      ...pageQuery
    } = query;
    const readsApps =
      (askedLive === "not" || askedWithLive === true) &&
      (await this.liveQuests.readsApps(projectId, user));
    const liveFilter = readsApps ? askedLive : undefined;
    const withLive = readsApps && askedWithLive;
    const result =
      liveFilter === "not"
        ? await this.liveQuests.notLivePage(projectId, where, pageQuery, offset)
        : offset === undefined
          ? await this.quests.paginate(pageQuery, { where }, { count: true })
          : await this.rawOffsetPage(pageQuery, where, offset);
    const live = withLive
      ? await this.liveQuests.liveByNumber(projectId)
      : undefined;
    const [resources, heldReasons] = await Promise.all([
      this.questMapper.mapQuestsToResources(result.content, user),
      this.questComments.holdReasonsFor(result.content),
    ]);
    return {
      ...result,
      content: resources.map((resource) => {
        const heldReason = heldReasons.get(resource.id);
        return {
          ...resource,
          metadata: {
            ...resource.metadata,
            ...(live ? { live: live.get(resource.shortId) ?? [] } : {}),
            ...(heldReason ? { heldReason } : {}),
          },
        };
      }),
    };
  }

  /**
   * The viewer's own open quests in one project.
   */
  public async getMyActiveQuests(
    projectId: number,
    user: UserAccountToken,
  ): Promise<QuestResource[]> {
    const mine = await this.quests.findMany({
      where: {
        projectId: { eq: projectId },
        completedAt: { isNull: true },
        acceptedBy: { eq: user.id },
      },
    });
    return await this.questMapper.mapQuestsToResources(mine, user);
  }

  /**
   * Preset counts and next release for the Quests preset bar.
   */
  public async getQuestPresets(
    projectId: number,
    userId: string | undefined,
  ): Promise<QuestPresets> {
    const [next] = await this.releases.findMany({
      where: {
        projectId: { eq: projectId },
        releasedAt: { isNull: true },
        // Never one planned for later (#Q6382).
        draftAt: { isNull: true },
      },
      orderBy: [{ column: "number", direction: "asc" }],
      limit: 1,
    });
    const count = async (key: QuestPresetKey) => {
      const preset = questPresetQuery(key, next?.id);
      if (!preset) return 0;
      const where = await this.questListWhere(
        projectId,
        this.presetListQuery(preset),
        userId,
      );
      return this.quests.count(where);
    };
    const counts = await Promise.all(QUEST_PRESET_KEYS.map(count));
    return {
      nextRelease: next
        ? { id: next.id, label: next.tag ?? next.title }
        : undefined,
      counts: Object.fromEntries(
        QUEST_PRESET_KEYS.map((key, i) => [key, counts[i]]),
      ) as QuestPresets["counts"],
    };
  }

  /**
   * Open-quest count for the sidebar badge.
   */
  public async countOpenQuests(projectId: number): Promise<number> {
    const where = await this.openQuests.where([projectId]);
    return this.quests.count(where);
  }

  /**
   * Lightweight quest references for wiki-link resolution and pickers.
   */
  public async listQuestRefs(
    projectId: number,
    query: {
      shortIds?: string;
      ids?: string;
      search?: string;
      status?: string;
      detail?: boolean;
    },
    user: UserAccountToken | undefined,
  ) {
    const columns = [
      "id",
      "shortId",
      "title",
      "acceptedAt",
      "completedAt",
      "landingAt",
      "shelvedAt",
      "heldAt",
      "draftAt",
    ] as const;
    const ref = (r: Pick<Quest, (typeof columns)[number]>) => ({
      shortId: r.shortId,
      title: r.title,
      id: r.id,
      status: this.questMapper.questStatus(r),
    });

    if (query.shortIds === undefined && query.ids === undefined) {
      const where = await this.questListWhere(
        projectId,
        {
          status: query.status ?? QUEST_STATUSES_WITH_DRAFTS,
          ...(query.search ? { search: query.search } : {}),
        },
        user?.id,
      );
      const recent = await this.quests.findMany({
        where,
        columns: [...columns],
        orderBy: [{ column: "updatedAt", direction: "desc" }],
        limit: QuestQueryService.PICKER_REF_COUNT,
      });
      return recent.map(ref);
    }

    const byId = query.ids !== undefined;
    const two = (r: { shortId: number; title: string }) => ({
      shortId: r.shortId,
      title: r.title,
    });
    const parsed = parseRefNumbers(byId ? query.ids : query.shortIds) ?? [];
    if (parsed.length === 0) return [];
    if (query.detail && !byId) {
      const detailed = await this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          shortId: { inArray: parsed },
        },
        columns: [
          ...columns,
          "objectives",
          "acceptedBy",
          "agentBot",
          "area",
          "priority",
          "size",
        ],
      });
      const botOf = await this.signatures.resolve(
        projectId,
        user,
        detailed.map((r) => r.agentBot),
      );
      return detailed.map((r) => ({
        ...ref(r),
        objectives: {
          completed: r.objectives.filter((it) => it.completed).length,
          total: r.objectives.length,
        },
        acceptedBy: r.acceptedBy ?? undefined,
        agentBot: botOf(r.agentBot),
        area: r.area ?? undefined,
        priority: r.priority,
        size: r.size ?? undefined,
      }));
    }
    const rows = await this.quests.findMany({
      where: {
        projectId: { eq: projectId },
        ...(byId
          ? { id: { inArray: parsed } }
          : { shortId: { inArray: parsed } }),
      },
      columns: byId ? [...columns] : ["shortId", "title"],
    });
    return byId ? rows.map((r) => ref(r as Quest)) : rows.map(two);
  }

  /**
   * Questline page payload: either the owning epic or the connected
   * `dependsOn` component containing the quest.
   */
  public async getQuestline(
    projectId: number,
    shortId: number,
    reader: UserAccountToken | undefined,
  ) {
    const focus = await this.quests.getOne({
      where: {
        projectId: { eq: projectId },
        shortId: { eq: shortId },
      },
    });

    if (focus.epicId != null) {
      const epic = await this.epics.findOne({
        where: { id: { eq: focus.epicId } },
      });
      if (epic) {
        return {
          epic: { number: epic.number, title: epic.title },
          quests: [],
        };
      }
    }

    const edges = await this.quests.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["id", "dependsOn"],
    });

    const component = this.connectedQuests(edges, focus.id);

    const rows = await this.quests.findMany({
      where: { id: { inArray: [...component] } },
    });

    return {
      quests: await this.questMapper.mapQuestsToResources(rows, reader),
    };
  }

  /**
   * Direct predecessor and dependents of one gate-loaded quest.
   */
  public async getQuestLine(quest: Quest) {
    const [predecessor, dependents] = await Promise.all([
      quest.dependsOn != null
        ? this.quests.findOne({
            where: { id: { eq: quest.dependsOn } },
          })
        : Promise.resolve(undefined),
      this.quests.findMany({
        where: { dependsOn: { eq: quest.id } },
      }),
    ]);

    return {
      predecessor: predecessor
        ? {
            id: predecessor.id,
            shortId: predecessor.shortId,
            title: predecessor.title,
            completedAt: predecessor.completedAt,
            shelvedAt: predecessor.shelvedAt,
            draftAt: predecessor.draftAt,
          }
        : undefined,
      dependents: dependents.map((d) => ({
        id: d.id,
        shortId: d.shortId,
        title: d.title,
        completedAt: d.completedAt,
        shelvedAt: d.shelvedAt,
        draftAt: d.draftAt,
      })),
    };
  }

  /**
   * Distinct tags used by any live quest in a project.
   */
  public async listQuestTags(projectId: number): Promise<string[]> {
    const t = this.quests.table;
    const statement =
      this.quests.provider.dialect === "sqlite"
        ? sql`SELECT DISTINCT je.value AS tag FROM ${t}, json_each(${t.tags}) AS je WHERE ${t.projectId} = ${projectId} AND ${t.deletedAt} IS NULL AND je.type = 'text'`
        : sql`SELECT DISTINCT tag_val.tag AS tag FROM ${t}, unnest(${t.tags}) AS tag_val(tag) WHERE ${t.projectId} = ${projectId} AND ${t.deletedAt} IS NULL AND tag_val.tag IS NOT NULL`;
    const rows = await this.quests.query(
      statement,
      z.object({ tag: z.string() }),
    );
    return rows.map((row) => row.tag).sort();
  }

  /**
   * Look up one quest by project and per-project shortId.
   */
  public async getQuestByShortId(
    projectId: number,
    shortId: number,
    reader: UserAccountToken | undefined,
  ): Promise<QuestResource> {
    const quest = await this.quests.getOne({
      where: {
        projectId: { eq: projectId },
        shortId: { eq: shortId },
      },
    });
    return this.questMapper.mapQuestToResource(quest, reader);
  }

  protected parseList(value: string | undefined): string[] {
    if (!value) return [];
    return value
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  }

  protected parseStatusList(value: string | undefined): QuestStatus[] {
    const known = new Set<string>(z.schema.enumOptions(questStatusSchema));
    return [...new Set(this.parseList(value))].filter(
      (entry): entry is QuestStatus => known.has(entry),
    );
  }

  protected parseIdList(value: string | undefined): number[] {
    return [
      ...new Set(
        this.parseList(value)
          .map((entry) => Number(entry))
          .filter((entry) => Number.isInteger(entry)),
      ),
    ];
  }

  protected parseReleaseFilter(value: string | undefined): {
    ids: number[];
    unattached: boolean;
  } {
    return {
      ids: this.parseIdList(value),
      unattached: this.parseList(value).includes(QUEST_RELEASE_NONE),
    };
  }

  protected parseEpicFilter(value: string | undefined): {
    ids: number[];
    loose: boolean;
  } {
    return {
      ids: this.parseIdList(value),
      loose: this.parseList(value).includes(QUEST_EPIC_NONE),
    };
  }

  protected statusConditions(status: QuestStatus): Record<string, any> {
    switch (status) {
      case "draft":
        return {
          draftAt: { isNotNull: true },
          acceptedAt: { isNull: true },
          completedAt: { isNull: true },
          shelvedAt: { isNull: true },
          heldAt: { isNull: true },
        };
      case "todo":
        return {
          acceptedAt: { isNull: true },
          completedAt: { isNull: true },
          shelvedAt: { isNull: true },
          heldAt: { isNull: true },
          draftAt: { isNull: true },
        };
      case "in_progress":
        return {
          acceptedAt: { isNotNull: true },
          completedAt: { isNull: true },
          heldAt: { isNull: true },
          reviewAt: { isNull: true },
        };
      case "review":
        return {
          reviewAt: { isNotNull: true },
          completedAt: { isNull: true },
          heldAt: { isNull: true },
        };
      case "on_hold":
        return {
          heldAt: { isNotNull: true },
          completedAt: { isNull: true },
          draftAt: { isNull: true },
        };
      case "landing":
        return {
          completedAt: { isNotNull: true },
          landingAt: { isNotNull: true },
        };
      case "completed":
        return {
          completedAt: { isNotNull: true },
          landingAt: { isNull: true },
        };
      case "shelved":
        return { shelvedAt: { isNotNull: true } };
      default:
        throw new AlephaError(
          `Unknown quest status: ${status satisfies never}`,
        );
    }
  }

  protected async questListWhere(
    projectId: number,
    query: QuestListQuery,
    userId: string | undefined,
  ): Promise<Record<string, any>> {
    const where = this.quests.createQueryWhere();
    where.projectId = { eq: projectId };

    if (query.search) {
      const idMatch = query.search.trim().match(/^#?(\d+)$/);
      if (idMatch) {
        where.shortId = { eq: Number.parseInt(idMatch[1], 10) };
      } else {
        where.title = { ilike: `%${query.search}%` };
      }
    }

    const groups: Array<Record<string, any>> = [];

    const release = this.parseReleaseFilter(query.releaseId);
    if (release.unattached && release.ids.length > 0) {
      groups.push({
        or: [
          { releaseId: { isNull: true } },
          release.ids.length === 1
            ? { releaseId: { eq: release.ids[0] } }
            : { releaseId: { inArray: release.ids } },
        ],
      });
    } else if (release.unattached) {
      where.releaseId = { isNull: true };
    } else if (release.ids.length === 1) {
      where.releaseId = { eq: release.ids[0] };
    } else if (release.ids.length > 1) {
      where.releaseId = { inArray: release.ids };
    }

    if (query.epic) {
      where.epicId = { eq: query.epic };
    }

    const epic = this.parseEpicFilter(query.epicId);
    const epicFiltered = epic.loose || epic.ids.length > 0;
    if (epicFiltered) {
      const named =
        epic.ids.length === 1
          ? { epicId: { eq: epic.ids[0] } }
          : { epicId: { inArray: epic.ids } };
      const none = { epicId: { isNull: true } };
      groups.push(
        epic.loose && epic.ids.length > 0
          ? { or: [none, named] }
          : epic.loose
            ? none
            : named,
      );
    }

    const areas = this.parseList(query.area);
    if (areas.length === 1) {
      where.area = { eq: areas[0] };
    } else if (areas.length > 1) {
      where.area = { inArray: areas };
    }

    const tags = this.parseList(query.tag);
    if (tags.length > 0) {
      const pattern = (tag: string) => `%"${tag.toLowerCase()}"%`;
      if (query.tagOp === "all") {
        groups.push(...tags.map((tag) => ({ tags: { like: pattern(tag) } })));
      } else if (query.tagOp === "none") {
        groups.push(
          ...tags.map((tag) => ({ tags: { notLike: pattern(tag) } })),
        );
      } else {
        groups.push({
          or: tags.map((tag) => ({ tags: { like: pattern(tag) } })),
        });
      }
    }

    const scopeOutDrafts = () => {
      if (query.epic) {
        return;
      }
      if (epic.ids.length === 0) {
        where.draftAt = { isNull: true };
      } else if (epic.loose) {
        groups.push({
          or: [
            { draftAt: { isNull: true } },
            epic.ids.length === 1
              ? { epicId: { eq: epic.ids[0] } }
              : { epicId: { inArray: epic.ids } },
          ],
        });
      }
    };

    const statuses = this.parseStatusList(query.status);
    if (statuses.length > 0 && query.statusOp === "not") {
      where.shelvedAt = { isNull: true };
      scopeOutDrafts();
      groups.push({
        not:
          statuses.length === 1
            ? this.statusConditions(statuses[0])
            : { or: statuses.map((status) => this.statusConditions(status)) },
      });
    } else if (statuses.length === 0) {
      where.shelvedAt = { isNull: true };
      scopeOutDrafts();
    } else if (statuses.length === 1) {
      Object.assign(where, this.statusConditions(statuses[0]));
      if (statuses[0] === "completed" || statuses[0] === "landing") {
        query.sort ??= "-completedAt";
      }
      if (statuses[0] === "shelved") query.sort ??= "-shelvedAt";
      if (statuses[0] === "on_hold") query.sort ??= "-heldAt";
    } else {
      groups.push({
        or: statuses.map((status) => this.statusConditions(status)),
      });
    }

    if (query.assignee === "me" && userId) {
      groups.push({ acceptedBy: { eq: userId } });
    } else if (query.assignee === "none") {
      groups.push({ acceptedBy: { isNull: true } });
    } else if (query.assignee === "agent") {
      groups.push({ agentJobId: { isNotNull: true } });
    } else if (
      query.assignee &&
      QuestQueryService.UUID.test(query.assignee) &&
      (await this.security.isMemberById(projectId, query.assignee))
    ) {
      groups.push({ acceptedBy: { eq: query.assignee } });
    }

    const knownPriorities: string[] = z.schema.enumOptions(prioritySchema);
    const priorities = this.parseList(query.priority).filter((value) =>
      knownPriorities.includes(value),
    );
    if (priorities.length > 0) {
      groups.push(
        priorities.length === 1
          ? { priority: { eq: priorities[0] } }
          : { priority: { inArray: priorities } },
      );
    }

    if (query.staleDays) {
      groups.push({
        acceptedAt: {
          isNotNull: true,
          lt: this.dt.now().subtract(query.staleDays, "day").toISOString(),
        },
      });
    }
    if (query.completedDays) {
      groups.push({
        completedAt: {
          gte: this.dt.now().subtract(query.completedDays, "day").toISOString(),
        },
      });
    }

    if (groups.length > 0) {
      where.and = groups;
    }

    return where;
  }

  protected async rawOffsetPage(
    query: { size?: number; sort?: string },
    where: Record<string, any>,
    offset: number,
  ) {
    const size = query.size ?? 10;
    const orderBy = (query.sort ?? "-updatedAt").split(",").map((part) => {
      const column = part.trim().replace(/^-/, "");
      return {
        column,
        direction: part.trim().startsWith("-") ? "desc" : "asc",
      } as const;
    });
    const [rows, total] = await Promise.all([
      this.quests.findMany({
        where,
        limit: size + 1,
        offset,
        orderBy: orderBy as any,
      }),
      this.quests.count(where),
    ]);
    const page = createPagination(rows, size, offset, orderBy);
    page.page.totalElements = total;
    page.page.totalPages = Math.ceil(total / size);
    return page;
  }

  protected presetListQuery(preset: QuestPresetQuery): QuestListQuery {
    return {
      status: preset.status,
      assignee: preset.assignee,
      priority: preset.priority,
      tag: preset.tag,
      releaseId: preset.release,
      staleDays: preset.stale ? Number(preset.stale) : undefined,
      completedDays: preset.completed ? Number(preset.completed) : undefined,
      epicId: preset.epic,
    };
  }

  protected connectedQuests(
    edges: Array<{ id: number; dependsOn?: number | null }>,
    startId: number,
  ): Set<number> {
    const neighbours = new Map<number, Set<number>>();
    const link = (from: number, to: number) => {
      const set = neighbours.get(from) ?? new Set<number>();
      set.add(to);
      neighbours.set(from, set);
    };

    for (const edge of edges) {
      if (edge.dependsOn == null) continue;
      link(edge.id, edge.dependsOn);
      link(edge.dependsOn, edge.id);
    }

    const seen = new Set<number>([startId]);
    const queue = [startId];
    while (queue.length > 0) {
      for (const next of neighbours.get(queue.shift()!) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }

    return seen;
  }
}
