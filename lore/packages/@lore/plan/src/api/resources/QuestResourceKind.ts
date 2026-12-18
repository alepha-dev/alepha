import {
  chunkList,
  CommentService,
  type ResourceRef,
  ResourceRegistry,
  SearchPreview,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import { quests } from "../entities/quests.ts";
import {
  linkedProjectErrorIds,
  type QuestSource,
} from "../schemas/questSourceSchema.ts";
import { PlanCommentSubjects } from "../services/PlanCommentSubjects.ts";
import { QuestResourceMapper } from "../services/QuestResourceMapper.ts";
import {
  type CreateQuestInput,
  QuestService,
} from "../services/QuestService.ts";

/**
 * The `quest` resource (`#Q`), registered by Work: how core resolves,
 * describes, finds and creates a quest without reading `quests` itself.
 *
 * `create` is what lets another module make one: an error forwarded to a
 * quest asks this kind, never `QuestService` (#Q2610).
 */
export class QuestResourceKind {
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly quests = $repository(quests);
  protected readonly questService = $inject(QuestService);
  protected readonly search = $inject(SearchPreview);
  protected readonly mapper = $inject(QuestResourceMapper);
  protected readonly comments = $inject(CommentService);

  constructor() {
    this.resources.register({
      kind: "quest",
      letter: "Q",
      order: 10,
      permission: "quest:read",
      page: {
        name: "projectQuest",
        params: (ref) => ({ shortId: ref.shortId }),
      },
      resolveNumbers: async (projectId, numbers) => {
        const unique = this.resources.validNumbers(numbers);
        if (unique.length === 0) return new Map();
        const rows = await this.quests.findMany({
          where: {
            projectId: { eq: projectId },
            shortId: { inArray: unique },
          },
          columns: ["id", "shortId"],
        });
        return new Map(rows.map((r) => [r.shortId, String(r.id)]));
      },
      describe: async (_projectId, ids) => {
        const numericIds = this.integers(ids);
        if (numericIds.length === 0) return [];
        const rows = await this.quests.findMany({
          where: { id: { inArray: numericIds } },
          columns: [
            "id",
            "shortId",
            "title",
            "acceptedAt",
            "completedAt",
            "landingAt",
            "shelvedAt",
            "heldAt",
            "draftAt",
          ],
        });
        return rows.map((r) => ({
          id: String(r.id),
          shortId: r.shortId,
          title: r.title,
          // What an error forwarded to it shows beside its number (#E185).
          status: this.mapper.questStatus(r),
        }));
      },
      describeMany: async (idsByProject) => {
        const out = new Map<number, ResourceRef[]>();
        const wantedByProject = new Map<number, Set<number>>();
        const allIds = new Set<number>();
        for (const [projectId, ids] of idsByProject) {
          const numeric = this.integers(ids);
          out.set(projectId, []);
          if (numeric.length === 0) continue;
          wantedByProject.set(projectId, new Set(numeric));
          for (const id of numeric) allIds.add(id);
        }
        const projectIds = [...wantedByProject.keys()];
        if (projectIds.length === 0 || allIds.size === 0) {
          return out;
        }
        for (const idChunk of chunkList([...allIds], 500)) {
          const rows = await this.quests.findMany({
            where: {
              id: { inArray: idChunk },
              projectId:
                projectIds.length === 1
                  ? { eq: projectIds[0] as number }
                  : { inArray: projectIds },
            },
            columns: [
              "id",
              "projectId",
              "shortId",
              "title",
              "acceptedAt",
              "completedAt",
              "landingAt",
              "shelvedAt",
              "heldAt",
              "draftAt",
            ],
          });
          for (const r of rows) {
            if (!wantedByProject.get(r.projectId)?.has(r.id)) continue;
            out.get(r.projectId)?.push({
              id: String(r.id),
              shortId: r.shortId,
              title: r.title,
              status: this.mapper.questStatus(r),
            });
          }
        }
        return out;
      },
      search: {
        find: async ({ projectId, raw, number, limit }) => {
          const rows = await this.quests.findMany({
            where: {
              projectId: { eq: projectId },
              ...(number === undefined
                ? { title: { ilike: `%${raw}%` } }
                : {
                    or: [
                      { shortId: { eq: number } },
                      { title: { ilike: `%${raw}%` } },
                    ],
                  }),
            },
            limit,
          });
          return rows.map((q) => ({
            kind: "quest" as const,
            id: String(q.id),
            shortId: q.shortId,
            title: q.title,
            description: this.search.preview(q.description),
          }));
        },
      },
      create: async (input) => {
        const quest = await this.questService.createQuest(
          input as unknown as CreateQuestInput,
        );
        return { id: quest.id, shortId: quest.shortId };
      },
      discard: async (id) => {
        await this.quests.deleteById(id, { force: true });
        // Nothing points at a quest made a moment ago, but its thread is no
        // longer a cascade (#E185): removed by hand, like every quest
        // delete.
        await this.comments.deleteForSubjects(PlanCommentSubjects.QUEST, [id]);
      },
      adopt: async ({ projectId, shortId, source }) => {
        const quest = await this.quests.findOne({
          where: { projectId: { eq: projectId }, shortId: { eq: shortId } },
        });
        if (!quest) {
          throw new NotFoundError(`No quest #Q${shortId} in this project`);
        }
        const existingSource = quest.source as Record<string, unknown> | null;
        const incomingErrorIds = linkedProjectErrorIds(source);
        const hasNonErrorKey = (obj: Record<string, unknown> | null) =>
          obj
            ? Object.entries(obj).some(
                ([k, v]) =>
                  k !== "projectErrorId" &&
                  k !== "projectErrorIds" &&
                  v !== undefined,
              )
            : false;

        if (incomingErrorIds.length > 0 && !hasNonErrorKey(source)) {
          if (hasNonErrorKey(existingSource)) {
            throw new BadRequestError(
              `Quest #Q${shortId} already has a source, which linking would overwrite`,
            );
          }
          const existingIds = linkedProjectErrorIds(existingSource);
          const merged = [...new Set([...existingIds, ...incomingErrorIds])];
          const nextSource: QuestSource = {
            projectErrorId: merged[0],
            ...(merged.length > 1 ? { projectErrorIds: merged } : {}),
          };
          await this.quests.updateById(quest.id, { source: nextSource });
          return { id: quest.id, shortId: quest.shortId };
        }

        if (existingSource && Object.keys(existingSource).length > 0) {
          throw new BadRequestError(
            `Quest #Q${shortId} already has a source, which linking would overwrite`,
          );
        }
        await this.quests.updateById(quest.id, { source });
        return { id: quest.id, shortId: quest.shortId };
      },
      disown: async (id, projectErrorId) => {
        if (projectErrorId === undefined) {
          await this.quests.updateById(id, { source: null });
          return;
        }
        const quest = await this.quests.findById(id);
        if (!quest?.source) {
          return;
        }
        const remaining = linkedProjectErrorIds(quest.source).filter(
          (eid) => eid !== projectErrorId,
        );
        if (remaining.length === 0) {
          await this.quests.updateById(id, { source: null });
          return;
        }
        const nextSource: QuestSource = {
          projectErrorId: remaining[0],
          ...(remaining.length > 1 ? { projectErrorIds: remaining } : {}),
        };
        await this.quests.updateById(id, { source: nextSource });
      },
    });
  }

  protected integers(ids: readonly string[]): number[] {
    return ids
      .map((id) => Number.parseInt(id, 10))
      .filter((n) => Number.isFinite(n));
  }
}
