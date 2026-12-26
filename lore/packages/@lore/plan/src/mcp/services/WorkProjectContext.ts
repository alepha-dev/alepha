import { JobKeyService } from "@lore/core/api";
import { ProjectContextRegistry } from "@lore/core/mcp";
import { $inject, Alepha } from "alepha";

import { EpicController } from "../../api/controllers/EpicController.ts";
import { ReleaseController } from "../../api/controllers/ReleaseController.ts";
import { AreaService } from "../../api/services/AreaService.ts";

/**
 * Work's sections of `project_context` and `project_info`, registered on
 * core's `ProjectContextRegistry` (#E75, #Q2623).
 */
export class WorkProjectContext {
  /**
   * Cap on each area's `description` as it crosses the MCP boundary.
   *
   * The area LIST is never capped: an agent that cannot see an existing area
   * name is exactly the agent that invents a new one, which is the regrowth
   * this exists to stop, so every area stays visible in full. Only each
   * entry's `description` is bounded, to keep the payload predictable.
   * `areas.description` carries no length limit at the entity level
   * (`meta({ size: "rich" })`), so this is the only thing standing between a
   * verbose write on the settings page and an unbounded MCP payload.
   */
  public static readonly AREA_DESCRIPTION_MAX_CHARS = 160;

  protected readonly alepha = $inject(Alepha);
  protected readonly registry = $inject(ProjectContextRegistry);
  protected readonly areaService = $inject(AreaService);
  protected readonly jobKeys = $inject(JobKeyService);

  /**
   * Resolved on use, never held as a field: a field would make `EpicController`
   * injected by a boot service, so it could never be a pure controller
   * created on its first request (#Q3399).
   */
  protected epicController(): EpicController {
    return this.alepha.inject(EpicController);
  }

  /**
   * Resolved on use, never held as a field: a field would make `ReleaseController`
   * injected by a boot service, so it could never be a pure controller
   * created on its first request (#Q3399).
   */
  protected releaseController(): ReleaseController {
    return this.alepha.inject(ReleaseController);
  }

  constructor() {
    // The `areas` table is the list. Only `name` + `description` cross the
    // MCP boundary: this is paid for on every orientation round-trip, and
    // the stats (`questCount`, dates) are a settings-page concern.
    this.registry.register({
      key: "work.areas",
      order: 10,
      capability: "plan",
      context: async ({ projectId, assignedWork }) => {
        // No quest born of outside text nobody confirmed, under a job key
        // (#Q4287).
        const hidden = await this.jobKeys.hiddenFor(projectId);
        return {
          areas: await this.areas(projectId),
          activeQuests: (await assignedWork)
            .filter((quest) => !hidden?.quests.has(quest.shortId))
            .map((quest) => ({
              id: quest.id,
              shortId: quest.shortId,
              title: quest.title,
              area: quest.area,
              priority: quest.priority,
              // Assigned and not started is planned work, not work the
              // agent is doing (#E196).
              ...(quest.started == null ? {} : { started: quest.started }),
            })),
        };
      },
      info: async ({ projectId }) => ({ areas: await this.areas(projectId) }),
    });

    this.registry.register({
      key: "work.plan",
      order: 20,
      capability: "plan",
      context: async ({ projectId }) => {
        // In one step (#Q2636). The epic index is never gated on an epic's
        // STATUS (same as an epic's own view of itself): orientation is
        // exactly what failed for the work that motivated this, thirteen
        // quests parked under one epic read as noise with no signal they
        // were one subject. The open releases, so an agent opens a session
        // already knowing what `0.28.0` is meant to contain; published ones
        // are dropped, since this index is for planning into.
        const [epics, openReleases] = await Promise.all([
          this.epicController().getEpics({ params: { projectId } }),
          this.releaseController().getOpenReleaseProgress({
            params: { projectId },
          }),
        ]);
        return {
          epics: epics.map((epic) => ({
            number: epic.number,
            title: epic.title,
            status: epic.status,
            questCount: epic.questCount,
            // Beside the count, so "draft, 9 specified" and "draft, 9
            // shipped" are distinguishable at orientation. Epic #27 was
            // worked to 9 of 9 while `planned`, and this is the field that
            // would have shown it.
            completed: epic.progress.completed,
          })),
          openReleases: openReleases.map((release) => ({
            tag: release.tag,
            title: release.title,
            targetDate: release.targetDate,
            completed: release.completed,
            total: release.total,
            // Omitted rather than `false` on every other release: an
            // orientation payload pays for every key on every row.
            ...(release.defaultSince ? { default: true } : {}),
            ...(release.draftAt ? { draft: true } : {}),
          })),
        };
      },
    });
  }

  /**
   * Every area, its description cut at
   * {@link WorkProjectContext.AREA_DESCRIPTION_MAX_CHARS} with an ellipsis.
   */
  protected async areas(
    projectId: number,
  ): Promise<Array<{ name: string; description: string }>> {
    const max = WorkProjectContext.AREA_DESCRIPTION_MAX_CHARS;
    return (await this.areaService.list(projectId)).map((area) => ({
      name: area.name,
      description:
        area.description.length > max
          ? `${area.description.slice(0, max)}…`
          : area.description,
    }));
  }
}
