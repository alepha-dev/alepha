import { ProjectEvents, QuestStatusPort } from "@lore/core/api";
import { type Project, projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { type Quest, quests } from "../entities/quests.ts";
import type { QuestStatus } from "../schemas/questResourceSchema.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";
import { WorkProjectEvents } from "./WorkProjectEvents.ts";

/**
 * `quest.status_changed` (#Q5804): one event per change of a quest's
 * status, `{from, to}`, whatever moved it (accept, review, approve, request
 * changes, complete, landing, landed, hold, unhold, a dated hold lifting,
 * shelve, unshelve, draft, ready, unassign). Its subject is the quest's
 * number, so a listener waits on one quest (a bot's `session_wake_on`).
 *
 * Recorded after the write, best effort: an event that fails to record is
 * logged and never undoes the transition.
 */
export class QuestStatusEvents {
  /**
   * Injected so the event is in the catalog whatever booted it.
   */
  protected readonly eventDefinitions = $inject(WorkProjectEvents);
  protected readonly events = $inject(ProjectEvents);
  protected readonly mapper = $inject(QuestResourceMapper);
  protected readonly quests = $repository(quests);
  protected readonly projects = $repository(projects);
  protected readonly log = $logger();
  protected readonly port = $inject(QuestStatusPort);

  constructor() {
    // A session wake on a quest reads its status here (#Q5804).
    this.port.register(async (projectId, shortId) => {
      const quest = await this.quests.findOne({
        where: { projectId: { eq: projectId }, shortId: { eq: shortId } },
      });
      return quest
        ? { status: this.mapper.questStatus(quest), title: quest.title }
        : undefined;
    });
  }

  /**
   * Runs a transition of `quest` and records the status change it made: the
   * status before is the gate-loaded row's, the one after the resource the
   * transition answers, so tracking reads nothing more.
   */
  public async track(
    quest: Quest,
    actorId: string | undefined,
    run: () => Promise<{ metadata: { status: QuestStatus } }>,
    project?: Pick<Project, "id" | "slug" | "title">,
  ): Promise<void> {
    const from = this.mapper.questStatus(quest);
    const result = await run();
    await this.changed(quest, from, result.metadata.status, actorId, project);
  }

  /**
   * Records `quest.status_changed` when `from` and `to` differ.
   */
  public async changed(
    quest: Pick<Quest, "id" | "projectId" | "shortId" | "title" | "area">,
    from: QuestStatus,
    to: QuestStatus,
    actorId?: string,
    knownProject?: Pick<Project, "id" | "slug" | "title">,
  ): Promise<void> {
    if (from === to) return;
    try {
      const project =
        knownProject ?? (await this.projects.getById(quest.projectId));
      await this.events.emit({
        projectId: quest.projectId,
        name: "quest.status_changed",
        subjectId: quest.shortId,
        ...(actorId ? { actorId } : {}),
        fields: {
          project: project.title,
          title: quest.title,
          quest_id: quest.id,
          shortId: quest.shortId,
          area: quest.area ?? "",
          from,
          to,
          actor_id: actorId ?? null,
          url: `/${project.slug || `project-${project.id}`}/quests/${quest.shortId}`,
        },
      });
    } catch (error) {
      this.log.warn("quest.status_changed could not be recorded", {
        questId: quest.id,
        from,
        to,
        error,
      });
    }
  }
}
