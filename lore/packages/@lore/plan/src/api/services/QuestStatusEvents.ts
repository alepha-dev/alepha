import {
  type ProjectEventInput,
  ProjectEvents,
  QuestStatusPort,
} from "@lore/core/api";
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
 * shelve, unshelve, draft, ready, unassign), and the bulk writes through
 * {@link trackMany} (#Q5832: a member's removal, an epic's draft or ready,
 * attach and detach, an epic's shelve, a job's hand-back). Its subject is the quest's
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
   * Runs a bulk write and records the status change of each quest it moved
   * (#Q5832): `before` holds the rows as they were, read with the write's own
   * filter, and each is read again once the write ran. A row that left the
   * filter meanwhile, or whose status did not move, records nothing. One
   * `emitMany` for the batch, best effort like {@link changed}.
   *
   * `unsigned`: Lore's own write, which names neither the job nor the bot
   * whose request it runs in (#E251).
   */
  public async trackMany<T>(
    before: ReadonlyArray<Quest>,
    actorId: string | undefined,
    run: () => Promise<T>,
    options: { unsigned?: boolean } = {},
  ): Promise<T> {
    const from = new Map(
      before.map((quest) => [quest.id, this.mapper.questStatus(quest)]),
    );
    const result = await run();
    if (from.size === 0) return result;
    try {
      const after = await this.quests.findMany({
        where: { id: { inArray: [...from.keys()] } },
      });
      const projectIds = [...new Set(after.map((quest) => quest.projectId))];
      const known = await this.projects.findMany({
        where: { id: { inArray: projectIds } },
      });
      const inputs: ProjectEventInput[] = [];
      for (const quest of after) {
        const was = from.get(quest.id);
        const now = this.mapper.questStatus(quest);
        const project = known.find((it) => it.id === quest.projectId);
        if (!was || was === now || !project) continue;
        inputs.push({
          ...this.input(quest, was, now, actorId, project),
          ...(options.unsigned ? { jobId: null } : {}),
        });
      }
      await this.events.emitMany(inputs);
    } catch (error) {
      this.log.warn("quest.status_changed could not be recorded", {
        quests: [...from.keys()],
        error,
      });
    }
    return result;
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
      await this.events.emit(this.input(quest, from, to, actorId, project));
    } catch (error) {
      this.log.warn("quest.status_changed could not be recorded", {
        questId: quest.id,
        from,
        to,
        error,
      });
    }
  }

  /**
   * {@link changed} for several quests of one project that made the same
   * change, each with its own actor: one `emitMany` (#Q6696).
   */
  public async changedMany(
    projectId: number,
    changes: ReadonlyArray<{
      quest: Pick<Quest, "id" | "projectId" | "shortId" | "title" | "area">;
      actorId?: string;
    }>,
    from: QuestStatus,
    to: QuestStatus,
  ): Promise<void> {
    if (from === to || changes.length === 0) return;
    try {
      const project = await this.projects.getById(projectId);
      await this.events.emitMany(
        changes.map(({ quest, actorId }) =>
          this.input(quest, from, to, actorId, project),
        ),
      );
    } catch (error) {
      this.log.warn("quest.status_changed could not be recorded", {
        quests: changes.map(({ quest }) => quest.id),
        from,
        to,
        error,
      });
    }
  }

  /**
   * The event of one change: its subject is the quest's number.
   */
  protected input(
    quest: Pick<Quest, "id" | "projectId" | "shortId" | "title" | "area">,
    from: QuestStatus,
    to: QuestStatus,
    actorId: string | undefined,
    project: Pick<Project, "id" | "slug" | "title">,
  ): ProjectEventInput {
    return {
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
    };
  }
}
