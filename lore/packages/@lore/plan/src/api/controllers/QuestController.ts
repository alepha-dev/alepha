import { $ownsProject } from "@lore/core/api";
import {
  prioritySchema,
  type Project,
  signedBotSchema,
} from "@lore/core/schemas";
import { $inject, Alepha, z } from "alepha";
import { $repository, db, pageQuerySchema } from "alepha/orm";
import { OwnedResourceProvider } from "alepha/security";
import { $action, okSchema } from "alepha/server";

import {
  type Quest,
  quests,
  REMINDER_INTERVAL_VALUES,
} from "../entities/quests.ts";
import { questCommitSchema } from "../schemas/questCommitSchema.ts";
import { questCreateSchema } from "../schemas/questCreateSchema.ts";
import {
  questFilterExtrasShape,
  questPresetsSchema,
} from "../schemas/questPresets.ts";
import {
  questResourceSchema,
  questStatusSchema,
} from "../schemas/questResourceSchema.ts";
import { questUsageInputSchema } from "../schemas/questUsageInputSchema.ts";
import { QuestLifecycleService } from "../services/QuestLifecycleService.ts";
import { QuestQueryService } from "../services/QuestQueryService.ts";
import { QuestResourceMapper } from "../services/QuestResourceMapper.ts";
import { QuestUpdateService } from "../services/QuestUpdateService.ts";
import { EpicController } from "./EpicController.ts";

export class QuestController {
  /**
   * How many numbers one `listQuestRefs` call reads.
   */
  static readonly MAX_REF_IDS = QuestQueryService.MAX_REF_IDS;

  /**
   * How many quests `listQuestRefs` answers without `shortIds`.
   */
  static readonly PICKER_REF_COUNT = QuestQueryService.PICKER_REF_COUNT;

  protected readonly alepha = $inject(Alepha);
  protected readonly quests = $repository(quests);
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly questMapper = $inject(QuestResourceMapper);
  protected readonly query = $inject(QuestQueryService);
  protected readonly updates = $inject(QuestUpdateService);
  protected readonly lifecycle = $inject(QuestLifecycleService);

  protected ownsProject(requires: string | string[]) {
    return $ownsProject({ requires, param: "projectId" });
  }

  protected ownsProjectFromQuery(requires: string | string[]) {
    return $ownsProject({ requires, param: "projectId", from: "query" });
  }

  protected ownsQuest(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.quests,
      param: "id",
    });
  }

  protected ownsProjectForWork(requires: string | string[]) {
    return $ownsProject({ requires, param: "projectId", capability: "plan" });
  }

  protected ownsProjectFromBodyForWork(requires: string | string[]) {
    return $ownsProject({
      requires,
      param: "projectId",
      from: "body",
      capability: "plan",
    });
  }

  protected ownsQuestForWork(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.quests,
      param: "id",
      capability: "plan",
    });
  }

  /**
   * The `shortId` of one quest of a project, or `undefined`.
   */
  async shortIdOf(projectId: number, id: number): Promise<number | undefined> {
    return this.query.shortIdOf(projectId, id);
  }

  protected readonly commitInputSchema = questCommitSchema
    .pick({ sha: true, message: true, repo: true })
    .extend({
      sha: z
        .string()
        .regex(/^[0-9a-fA-F]{7,40}$/)
        .describe("Commit sha, 7 to 40 hex characters."),
    });

  addQuestCommit = $action({
    method: "POST",
    path: "/addQuestCommit/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: this.commitInputSchema,
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.updates.addQuestCommit(this.owned.get<Quest>(), body, user),
  });

  createQuest = $action({
    method: "POST",
    path: "/createQuest",
    use: [this.ownsProjectFromBodyForWork("quest:create")],
    schema: {
      body: questCreateSchema,
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.updates.createQuest(body, this.owned.authority<Project>(), user, {
        attachEpic: async (epicId, questId) => {
          await this.alepha.inject(EpicController).attachQuest(
            {
              params: { id: epicId },
              body: { questId },
            },
            { user },
          );
        },
        assignQuest: (questId, userId) =>
          this.assignQuest(
            {
              params: { id: questId },
              body: { userId },
            },
            { user },
          ),
      }),
  });

  getQuests = $action({
    path: "/getQuests/:projectId",
    method: "GET",
    use: [this.ownsProject("quest:read")],
    schema: {
      params: z.object({
        projectId: z.integer(),
      }),
      query: pageQuerySchema.extend({
        status: z.string().optional(),
        search: z.string().optional(),
        releaseId: z.string().optional(),
        epic: z.integer().optional(),
        epicId: z.string().optional(),
        area: z.string().optional(),
        tag: z.string().optional(),
        statusOp: z.enum(["is", "not"]).optional(),
        tagOp: z.enum(["any", "all", "none"]).optional(),
        offset: z.integer().min(0).optional(),
        live: z.string().optional(),
        withLive: z.boolean().optional(),
        ...questFilterExtrasShape,
      }),
      response: db.page(questResourceSchema),
    },
    handler: async ({ params, query, user }) =>
      this.query.getQuests(params.projectId, query, user),
  });

  getMyActiveQuests = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/my-active-quests",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.array(questResourceSchema),
    },
    handler: async ({ params, user }) =>
      this.query.getMyActiveQuests(params.projectId, user),
  });

  getQuestPresets = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/quests/presets",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: questPresetsSchema,
    },
    handler: async ({ params, user }) =>
      this.query.getQuestPresets(params.projectId, user?.id),
  });

  countOpenQuests = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/quests/count",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({ count: z.integer() }),
    },
    handler: async ({ params }) => ({
      count: await this.query.countOpenQuests(params.projectId),
    }),
  });

  listQuestRefs = $action({
    use: [this.ownsProject("quest:read")],
    method: "GET",
    path: "/projects/:projectId/quests/refs",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        shortIds: z.string().optional(),
        ids: z.string().optional(),
        search: z.string().optional(),
        status: z.string().optional(),
        // With the status, the objectives done and who works on it, for a row
        // or a card that shows them (#Q5992, #Q6591). A link reads none, so
        // it does not ask.
        detail: z.boolean().optional(),
      }),
      response: z.array(
        z.object({
          shortId: z.integer(),
          title: z.string(),
          id: z.integer().optional(),
          status: questStatusSchema.optional(),
          objectives: z
            .object({ completed: z.integer(), total: z.integer() })
            .optional(),
          acceptedBy: z.uuid().optional(),
          agentBot: signedBotSchema.optional(),
          area: z.string().optional(),
          priority: prioritySchema.optional(),
          size: z.integer().optional(),
        }),
      ),
    },
    handler: async ({ params, query, user }) =>
      this.query.listQuestRefs(params.projectId, query, user),
  });

  getQuestline = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/quests/:shortId/questline",
    schema: {
      params: z.object({
        projectId: z.integer(),
        shortId: z.integer(),
      }),
      response: z.object({
        epic: z
          .object({
            number: z.integer(),
            title: z.string(),
          })
          .optional(),
        quests: z.array(questResourceSchema),
      }),
    },
    handler: async ({ params, user }) =>
      this.query.getQuestline(params.projectId, params.shortId, user),
  });

  getQuestLine = $action({
    path: "/getQuestLine/:id",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: z.object({
        predecessor: z
          .object({
            id: z.integer(),
            shortId: z.integer(),
            title: z.string(),
            completedAt: z.datetime().optional(),
            shelvedAt: z.datetime().optional(),
            draftAt: z.datetime().optional(),
          })
          .optional(),
        dependents: z.array(
          z.object({
            id: z.integer(),
            shortId: z.integer(),
            title: z.string(),
            completedAt: z.datetime().optional(),
            shelvedAt: z.datetime().optional(),
            draftAt: z.datetime().optional(),
          }),
        ),
      }),
    },
    handler: async () => this.query.getQuestLine(this.owned.get<Quest>()),
  });

  listQuestTags = $action({
    path: "/listQuestTags",
    method: "GET",
    use: [this.ownsProjectFromQuery("quest:read")],
    description: "Return the distinct set of tags used in a project.",
    schema: {
      query: z.object({ projectId: z.integer() }),
      response: z.array(z.string()),
    },
    handler: async ({ query }) => this.query.listQuestTags(query.projectId),
  });

  unassignQuest = $action({
    method: "POST",
    path: "/unassignQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      query: z.object({
        keepAssignee: z.boolean().optional(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ query, user }) =>
      this.lifecycle.unassignQuest(
        this.owned.get<Quest>(),
        query.keepAssignee,
        user,
      ),
  });

  shelveQuest = $action({
    method: "POST",
    path: "/shelveQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) =>
      this.lifecycle.shelveQuest(this.owned.get<Quest>(), user),
  });

  unshelveQuest = $action({
    method: "POST",
    path: "/unshelveQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) =>
      this.lifecycle.unshelveQuest(this.owned.get<Quest>(), user),
  });

  holdQuest = $action({
    method: "POST",
    path: "/holdQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        reason: z.string().min(1).meta({ size: "rich" }),
        agent: z.boolean().optional(),
        until: z.datetime().optional(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.lifecycle.holdQuest(
        this.owned.get<Quest>(),
        this.owned.authority<Project>(),
        body,
        user,
      ),
  });

  unholdQuest = $action({
    method: "POST",
    path: "/unholdQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) =>
      this.lifecycle.unholdQuest(this.owned.get<Quest>(), user),
  });

  markQuestLanded = $action({
    method: "POST",
    path: "/markQuestLanded/:id",
    use: [this.ownsQuest("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) =>
      this.lifecycle.markQuestLanded(this.owned.get<Quest>(), user),
  });

  requestQuestReview = $action({
    method: "POST",
    path: "/requestQuestReview/:id",
    use: [this.ownsQuest("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z
        .object({
          message: z.string().max(4000).optional(),
        })
        .optional(),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.lifecycle.requestReview(
        this.owned.get<Quest>(),
        this.owned.get<Project>(),
        body,
        user,
      ),
  });

  approveQuest = $action({
    method: "POST",
    path: "/approveQuest/:id",
    use: [this.ownsQuest("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z
        .object({
          message: z.string().max(4000).optional(),
        })
        .optional(),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.lifecycle.approveQuest(
        this.owned.get<Quest>(),
        this.owned.get<Project>(),
        body,
        user,
      ),
  });

  requestQuestChanges = $action({
    method: "POST",
    path: "/requestQuestChanges/:id",
    use: [this.ownsQuest("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        reason: z.string().min(1).max(4000),
      }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.lifecycle.requestChanges(
        this.owned.get<Quest>(),
        this.owned.get<Project>(),
        body,
        user,
      ),
  });

  draftQuest = $action({
    method: "POST",
    path: "/draftQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) =>
      this.lifecycle.draftQuest(this.owned.get<Quest>(), user),
  });

  readyQuest = $action({
    method: "POST",
    path: "/readyQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) =>
      this.lifecycle.readyQuest(this.owned.get<Quest>(), user),
  });

  acceptQuest = $action({
    method: "POST",
    path: "/acceptQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      // In the query, not a body: a client published before it posts none,
      // and a body schema would refuse its request.
      query: z.object({
        /**
         * The branch the caller works the quest on (#Q5971), for a
         * session Lore did not start: a job's own is read from its key.
         */
        branch: z.string().max(200).optional(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user, query }) =>
      this.lifecycle.acceptQuest(
        this.owned.get<Quest>(),
        this.owned.authority<Project>(),
        user,
        query.branch,
      ),
  });

  assignQuest = $action({
    method: "POST",
    path: "/assignQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        userId: z.uuid(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.lifecycle.assignQuest(
        this.owned.get<Quest>(),
        this.owned.authority<Project>(),
        body.userId,
        user,
      ),
  });

  setQuestKanbanColumn = $action({
    method: "POST",
    path: "/setQuestKanbanColumn/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        kanbanColumn: z.string(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.updates.setQuestKanbanColumn(
        this.owned.get<Quest>(),
        this.owned.authority<Project>(),
        body.kanbanColumn,
        user,
      ),
  });

  setQuestReminder = $action({
    method: "POST",
    path: "/setQuestReminder/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        interval: z
          .enum(REMINDER_INTERVAL_VALUES)
          .meta({ mode: "text" })
          .nullable(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.updates.setQuestReminder(
        this.owned.get<Quest>(),
        this.owned.authority<Project>(),
        body.interval,
        user,
      ),
  });

  completeQuest = $action({
    method: "POST",
    path: "/completeQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        message: z.string().meta({ size: "rich" }).optional(),
        waive: z
          .array(
            z.object({
              objectiveId: z.integer().min(0),
              reason: z.string().min(1),
            }),
          )
          .optional(),
        commits: z.array(this.commitInputSchema).optional(),
        usage: z.array(questUsageInputSchema).max(20).optional(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.lifecycle.completeQuest(
        this.owned.get<Quest>(),
        this.owned.authority<Project>(),
        body,
        user,
      ),
  });

  getQuestById = $action({
    path: "/getQuestById/:id",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) =>
      this.questMapper.mapQuestToResource(this.owned.get<Quest>(), user),
  });

  getQuestByShortId = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/quests/:shortId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        shortId: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) =>
      this.query.getQuestByShortId(params.projectId, params.shortId, user),
  });

  updateQuestById = $action({
    method: "POST",
    path: "/updateQuestById/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: quests.schema
        .pick({
          title: true,
          description: true,
          area: true,
          priority: true,
          size: true,
          objectives: true,
          attachments: true,
          completionMessage: true,
          tags: true,
        })
        .partial()
        .extend({
          objectives: z
            .array(
              quests.schema.shape.objectives.element.extend({
                id: z.integer().min(0).optional(),
              }),
            )
            .optional(),
          dependsOn: z.integer().nullable().optional(),
          releaseId: z.integer().nullable().optional(),
          epicId: z.integer().nullable().optional(),
          feedbackId: z.integer().nullable().optional(),
          estimateMinutes: z.integer().min(1).nullable().optional(),
          dueAt: z.datetime().nullable().optional(),
          area: z.string().max(48).optional(),
          expectedUpdatedAt: z.datetime().optional(),
          expectedVersion: z.integer().nonnegative().optional(),
        }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.updates.updateQuest(
        this.owned.get<Quest>(),
        this.owned.authority<Project>(),
        body,
        user,
        {
          attachEpic: async (epicId, questId) => {
            await this.alepha
              .inject(EpicController)
              .moveQuest(
                { params: { id: epicId }, body: { questId, to: "in" } },
                { user },
              );
          },
          detachEpic: async (epicId, questId) => {
            await this.alepha
              .inject(EpicController)
              .moveQuest(
                { params: { id: epicId }, body: { questId, to: "out" } },
                { user },
              );
          },
        },
      ),
  });

  completeObjective = $action({
    method: "POST",
    path: "/completeObjective/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        objectiveId: z.integer().min(0),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user, body }) =>
      this.updates.completeObjective(
        this.owned.get<Quest>(),
        body.objectiveId,
        user,
      ),
  });

  updateQuestObjectives = $action({
    method: "POST",
    path: "/updateQuestObjectives/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        objectives: z.array(
          z.object({
            id: z.integer().min(0).optional(),
            title: z.string(),
            completed: z.boolean(),
          }),
        ),
      }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.updates.updateQuestObjectives(
        this.owned.get<Quest>(),
        this.owned.authority<Project>(),
        body.objectives,
        user,
      ),
  });

  deleteQuest = $action({
    method: "POST",
    path: "/deleteQuest/:id",
    use: [this.ownsQuestForWork("quest:delete")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ user }) => {
      await this.updates.deleteQuest(
        this.owned.get<Quest>(),
        this.owned.authority<Project>(),
        user,
      );
      return { ok: true };
    },
  });

  startTimer = $action({
    method: "POST",
    path: "/startTimer/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) =>
      this.updates.startTimer(this.owned.get<Quest>(), user),
  });

  stopTimer = $action({
    method: "POST",
    path: "/stopTimer/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) =>
      this.updates.stopTimer(this.owned.get<Quest>(), user),
  });
}
