import { $inject, $pipeline } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $lock } from "alepha/lock";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, NotFoundError } from "alepha/server";

import { type Project, projects } from "../entities/projects.ts";
import type { DashboardCardResource } from "../schemas/dashboardCardResourceSchema.ts";
import { DashboardSlotRegistry } from "./DashboardSlotRegistry.ts";
import {
  type DashboardCardInput,
  type DashboardCardProvenance,
  ProjectDashboardCardService,
} from "./ProjectDashboardCardService.ts";
import { ProjectDashboardService } from "./ProjectDashboardService.ts";
import { ProjectRecencyService } from "./ProjectRecencyService.ts";

/**
 * What turns the computed board into stored cards (#Q5930).
 *
 * The first dashboard shows a computed board only while it holds no stored
 * card, so the first card stored on it would replace every tile the project
 * was looking at. Everything that adds one goes through here: Customize, the
 * add action (the web, MCP and the CLI) and a card pinned from a chat.
 */
export class ProjectDashboardBoardService {
  protected readonly projects = $repository(projects);
  protected readonly cards = $inject(ProjectDashboardCardService);
  protected readonly dashboards = $inject(ProjectDashboardService);
  protected readonly slots = $inject(DashboardSlotRegistry);
  protected readonly recency = $inject(ProjectRecencyService);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * How long a project goes without a recorded write before its computed
   * board is a dormant one (#Q2662).
   */
  protected static readonly DORMANT_AFTER_DAYS = 90;

  /**
   * Since when the project has been quiet, when that makes its computed board
   * dormant; undefined on any other.
   */
  public async dormantSince(project: Project): Promise<string | undefined> {
    const [last] = await this.recency.lastActivity([
      { id: project.id, updatedAt: project.updatedAt },
    ]);
    const quietFor = this.dateTime.nowMillis() - Date.parse(last!.at);
    return quietFor >
      ProjectDashboardBoardService.DORMANT_AFTER_DAYS * 86_400_000
      ? last!.at
      : undefined;
  }

  /**
   * "Customize": copy the computed board into storage, as `user` sees it.
   * Refused on a dashboard that is not the first, or is stored already.
   */
  public async customize(
    projectId: number,
    dashboardId: number | undefined,
    user: UserAccountToken,
  ): Promise<DashboardCardResource[]> {
    const target = await this.dashboards.target(projectId, dashboardId);
    if (!target.first) {
      throw new BadRequestError(
        "Only the first dashboard has a computed board to customize",
      );
    }
    const copied = await this.store(projectId, user);
    if (!copied) {
      throw new BadRequestError("This board is already customized");
    }
    return copied;
  }

  /**
   * Add a card, keeping the tiles the board shows: a computed board is
   * copied into storage first. The card is checked before anything is
   * written, so a refused one leaves the board computed.
   */
  public async add(
    projectId: number,
    dashboardId: number | undefined,
    input: DashboardCardInput,
    user: UserAccountToken,
    provenance?: DashboardCardProvenance,
  ): Promise<DashboardCardResource> {
    await this.cards.check(projectId, input);
    const target = await this.dashboards.target(projectId, dashboardId);
    if (target.first && (await this.cards.isEmpty(target))) {
      await this.store(projectId, user);
    }
    return this.cards.add(projectId, dashboardId, input, provenance);
  }

  /**
   * Copy the first dashboard's computed tiles into storage, or undefined when
   * it holds stored cards already.
   *
   * ⚠️ One copy at a time per project, across replicas: two cards added at
   * once (a bot's parallel calls) would otherwise both find the board empty
   * and store every tile twice. The second waits, then finds it stored.
   */
  protected readonly store = $pipeline({
    use: [
      $lock({
        name: (projectId: number) => `dashboard-copy:${projectId}`,
        wait: true,
        maxDuration: [30, "seconds"],
      }),
    ],
    handler: async (
      projectId: number,
      user: UserAccountToken,
    ): Promise<DashboardCardResource[] | undefined> => {
      const target = await this.dashboards.target(projectId);
      if (!(await this.cards.isEmpty(target))) {
        return undefined;
      }
      const project = await this.projects.findOne({
        where: { id: { eq: projectId } },
      });
      if (!project) {
        throw new NotFoundError("Project not found");
      }
      // As the page computes it, or the tiles kept would not be those shown.
      const computed = await this.slots.compute(project, user, undefined, {
        dormant: !!(await this.dormantSince(project)),
      });
      return this.cards.copy(
        projectId,
        target.row?.id,
        computed.cards.map((card) => ({
          metric: card.metric,
          scope: card.scope,
          filters: card.filters,
          size: card.size,
          height: card.height,
          section: card.section,
        })),
      );
    },
  });
}
