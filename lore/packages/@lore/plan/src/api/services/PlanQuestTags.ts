import { QuestTagRegistry } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { quests } from "../entities/quests.ts";

/**
 * Plan's half of `QuestTagRegistry` (#E245, #Q5764): adds or removes one tag
 * on a quest by its number, keeping the others, so a job's waiting question
 * can tag its quest `needs-answer` from `@lore/chat`.
 */
export class PlanQuestTags {
  protected readonly registry = $inject(QuestTagRegistry);
  protected readonly quests = $repository(quests);

  constructor() {
    this.registry.registerWriter((projectId, number, tag, on) =>
      this.set(projectId, number, tag, on),
    );
  }

  protected async set(
    projectId: number,
    number: number,
    tag: string,
    on: boolean,
  ): Promise<boolean> {
    const quest = await this.quests.findOne({
      where: { projectId: { eq: projectId }, shortId: { eq: number } },
    });
    if (!quest) return false;
    const tags = quest.tags ?? [];
    const has = tags.includes(tag);
    if (has === on) return false;
    await this.quests.updateById(quest.id, {
      tags: on ? [...tags, tag] : tags.filter((it) => it !== tag),
    });
    return true;
  }
}
