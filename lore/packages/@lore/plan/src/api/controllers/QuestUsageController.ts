import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { OwnedResourceProvider } from "alepha/security";
import { $action } from "alepha/server";

import { type Epic, epics } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { epicUsageSchema } from "../schemas/epicUsageSchema.ts";
import { questUsageEntrySchema } from "../schemas/questUsageEntrySchema.ts";
import { questUsageInputSchema } from "../schemas/questUsageInputSchema.ts";
import { questUsageResourceSchema } from "../schemas/questUsageResourceSchema.ts";
import { QuestUsageService } from "../services/QuestUsageService.ts";

/**
 * What working a quest cost (#E212, #Q5134): its usage entries, read and
 * added. `quest_usage_add` over MCP and `lore quest usage add` call
 * {@link addQuestUsage}; `quest_get` reads the same entries through
 * `QuestUsageService` beside the rest of its enrichment. An epic's total
 * is {@link getEpicUsage}.
 *
 * Adding is allowed on a completed quest (a review after the close), and
 * needs `quest:update`, as recording a commit does.
 */
export class QuestUsageController {
  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly usage = $inject(QuestUsageService);

  /**
   * Declared above the actions: a field initializer reading a field
   * declared below it sees `undefined`.
   */
  protected ownsQuest = (requires: string) =>
    $ownsProject({ requires, repository: () => this.quests, param: "id" });

  protected ownsQuestForWork = (requires: string) =>
    $ownsProject({
      requires,
      repository: () => this.quests,
      param: "id",
      capability: "plan",
    });

  protected ownsEpic = (requires: string) =>
    $ownsProject({ requires, repository: () => this.epics, param: "id" });

  /**
   * An epic's cost (#Q5138): the sum of its quests' entries, nothing else
   * (epic review decision 10: a job on the epic itself, like a plan
   * review, is not counted), self-reported apart.
   */
  getEpicUsage = $action({
    path: "/getEpicUsage/:id",
    method: "GET",
    use: [this.ownsEpic("epic:read")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: epicUsageSchema,
    },
    handler: async () => this.usage.epicUsageOf(this.owned.get<Epic>()),
  });

  getQuestUsage = $action({
    path: "/getQuestUsage/:id",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: questUsageResourceSchema,
    },
    handler: async () => this.usage.usageOf(this.owned.get<Quest>().id),
  });

  addQuestUsage = $action({
    method: "POST",
    path: "/addQuestUsage/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: questUsageInputSchema,
      response: questUsageEntrySchema,
    },
    handler: async ({ body, user }) => {
      const quest = this.owned.get<Quest>();
      const row = await this.usage.add(quest, body, user);
      return this.usage.entryOf(row);
    },
  });
}
