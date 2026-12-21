import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import {
  type ProjectDashboardCard,
  projectDashboardCards,
} from "../entities/projectDashboardCards.ts";
import type { DashboardCardResource } from "../schemas/dashboardCardResourceSchema.ts";
import { DashboardMetricCatalog } from "../schemas/DashboardMetricCatalog.ts";
import type { DashboardScope } from "../schemas/dashboardScopeSchema.ts";
import { DashboardFilterRefusal } from "./DashboardFilterRefusal.ts";
import { DashboardMetricRegistry } from "./DashboardMetricRegistry.ts";
import {
  type DashboardTarget,
  ProjectDashboardService,
} from "./ProjectDashboardService.ts";

/**
 * Where a pinned Bot card was copied from (#Q5929), and when the bot showed
 * it. Only a caller that read the card itself from storage may give one.
 */
export interface DashboardCardProvenance {
  messageId: string;
  cardIndex: number;
  shownAt: string;
}

/**
 * A card to store, as the caller asked for it.
 */
export interface DashboardCardInput {
  metric: string;
  scope: DashboardScope;
  filters?: Record<string, unknown>;
  size?: number;
  height?: number;
  section?: string;
}

/**
 * Storage and layout of one project's dashboard cards.
 *
 * The project-board twin of `DashboardCardService`, and deliberately not a
 * branch inside it: the board belongs to the project rather than to the
 * reader, so every query names a `projectId` and none of them names a user.
 *
 * Two rules live here rather than in the controller:
 *
 * 1. **Validation is against the registry, both ways.** A card is written
 *    only if its metric exists, may be offered on a project board, accepts
 *    that scope kind, its filters parse, and its resolver's `checkFilters`
 *    accepts them (#Q3709). It is read back with its filters
 *    re-parsed, so a card stored before a metric's vocabulary changed
 *    degrades to that metric's defaults instead of resolving against a
 *    half-understood config.
 * 2. **Every list is one dashboard's (#Q3298).** A method takes the
 *    dashboard's id, and none means the project's first. A card with no
 *    `dashboardId` belongs to the first, so a read of the first matches it,
 *    and a write that needs the first's row creates it and adopts it
 *    (`ProjectDashboardService.targetForWrite`).
 * 3. **What a snapshot says of itself is the server's (#Q5929).** A Bot card's
 *    date and provenance are set here and nowhere in the caller's input: a
 *    write of `filters` or `metric` dates the content and clears the
 *    provenance, and only {@link add}'s `provenance` sets one.
 * 4. **Nothing seeds.** {@link list} returns what is there, which on a new
 *    project is an empty array, and it writes nothing on the way. There is no
 *    seeding marker here because there is nothing for one to tell apart —
 *    see `projectDashboardCards`.
 */
export class ProjectDashboardCardService {
  protected readonly cards = $repository(projectDashboardCards);
  protected readonly catalog = $inject(DashboardMetricCatalog);
  protected readonly dashboards = $inject(ProjectDashboardService);
  protected readonly metrics = $inject(DashboardMetricRegistry);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * This project's cards, in grid order.
   *
   * ⚠️ Writes nothing. A project that has never been looked at and a project
   * whose board was emptied by hand are the same state on purpose.
   */
  async list(
    projectId: number,
    dashboardId?: number,
  ): Promise<DashboardCardResource[]> {
    const target = await this.dashboards.target(projectId, dashboardId);
    return this.listOn(target);
  }

  /**
   * The cards of a dashboard already resolved, in grid order.
   */
  async listOn(target: DashboardTarget): Promise<DashboardCardResource[]> {
    const rows = await this.cards.findMany({
      where: this.on(target),
      orderBy: [
        { column: "position", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
    });
    return rows.map((row) => this.toResource(row));
  }

  /**
   * Whether the dashboard holds no stored card.
   */
  async isEmpty(target: DashboardTarget): Promise<boolean> {
    const rows = await this.cards.findMany({
      where: this.on(target),
      columns: ["id"],
      limit: 1,
    });
    return rows.length === 0;
  }

  /**
   * Refuse a card {@link add} would refuse, writing nothing, and answer its
   * filters parsed.
   */
  async check(
    projectId: number,
    input: DashboardCardInput,
  ): Promise<Record<string, unknown>> {
    const filters = this.validate(input.metric, input.scope, input.filters);
    await this.metrics.checkFilters(projectId, input.metric, filters);
    return filters;
  }

  /**
   * Add a card at the end of the dashboard's grid. `provenance` is Lore's own
   * pin's, never a caller's.
   *
   * ⚠️ A caller adding what a person asked for goes through
   * `ProjectDashboardBoardService.add`: the first card stored on a computed
   * board replaces every tile it shows.
   */
  async add(
    projectId: number,
    dashboardId: number | undefined,
    input: DashboardCardInput,
    provenance?: DashboardCardProvenance,
  ): Promise<DashboardCardResource> {
    const filters = await this.check(projectId, input);
    const target = await this.dashboards.targetForWrite(projectId, dashboardId);

    const last = await this.cards.findMany({
      where: this.on(target),
      orderBy: [{ column: "position", direction: "desc" }],
      limit: 1,
    });

    const row = await this.cards.create({
      projectId,
      dashboardId: target.row.id,
      metric: input.metric,
      scope: input.scope,
      filters,
      size:
        input.size ?? this.catalog.find(input.metric)?.defaultSize?.size ?? 1,
      height:
        input.height ?? this.catalog.find(input.metric)?.defaultSize?.height,
      section: input.section,
      position: (last[0]?.position ?? -1) + 1,
      contentAt: provenance?.shownAt ?? this.dateTime.nowISOString(),
      pinnedMessageId: provenance?.messageId,
      pinnedCardIndex: provenance?.cardIndex,
    });

    return this.toResource(row);
  }

  /**
   * Change a card's metric configuration or its width.
   */
  async update(
    projectId: number,
    cardId: number,
    input: {
      metric?: string;
      scope?: DashboardScope;
      filters?: Record<string, unknown>;
      size?: number;
      height?: number;
      section?: string;
    },
  ): Promise<DashboardCardResource> {
    const current = await this.own(projectId, cardId);
    const metric = input.metric ?? current.metric;
    const scope = input.scope ?? current.scope;
    // A write of the layout alone leaves the stored filters as they are,
    // unchecked (#Q5928): a Bot card holding a block this version does not
    // know could not be resized otherwise.
    const configured =
      input.metric !== undefined ||
      input.scope !== undefined ||
      input.filters !== undefined;
    // New content, even when the figures are the same: whoever sent them did
    // check them (#Q5929).
    const content = input.metric !== undefined || input.filters !== undefined;
    let filters: Record<string, unknown> | undefined;
    if (configured) {
      // A metric change invalidates the old filters by definition, so they are
      // re-derived from the new metric's defaults unless the caller sent some.
      filters = this.validate(
        metric,
        scope,
        input.filters ?? (input.metric ? undefined : current.filters),
      );
      await this.metrics.checkFilters(projectId, metric, filters);
    }

    const row = await this.cards.updateOne(
      { id: { eq: current.id } },
      {
        // Only what was sent, `undefined` being left alone: a resize that
        // wrote back the content it read would undo a refresh made meanwhile.
        ...(content
          ? {
              metric,
              filters,
              contentAt: this.dateTime.nowISOString(),
              pinnedMessageId: null,
              pinnedCardIndex: null,
            }
          : {}),
        scope: input.scope,
        size: input.size ?? current.size,
        height: input.height ?? current.height,
        // An empty string clears the heading, as `null`: the ORM drops an
        // `undefined` key from an update. Absent leaves it alone.
        section:
          input.section === undefined ? current.section : input.section || null,
      },
    );

    return this.toResource(row);
  }

  /**
   * Copy the computed board into storage: "Customize" (#Q2660).
   *
   * Refused when the dashboard already has stored cards: the computed board
   * only exists while it has none, so a second copy can only be a stale
   * click, and appending it would double the board.
   *
   * ⚠️ **No transaction on D1.** The copy is ONE `createMany`, which is one
   * INSERT for a board of this size (a computed board has at most one tile
   * per slot, eight, and D1 binds about eleven rows of this width per
   * statement). Should a future board outgrow one statement, a copy that
   * fails half-way is harmless by construction: the stored board simply
   * has fewer cards, every one of them valid, and the owner can add or
   * reset.
   */
  async copy(
    projectId: number,
    dashboardId: number | undefined,
    cards: Array<{
      metric: string;
      scope: DashboardScope;
      filters: Record<string, unknown>;
      size: number;
      height?: number;
      section?: string;
    }>,
  ): Promise<DashboardCardResource[]> {
    const target = await this.dashboards.targetForWrite(projectId, dashboardId);
    if (!(await this.isEmpty(target))) {
      throw new BadRequestError("This board is already customized");
    }
    if (cards.length === 0) {
      return [];
    }
    const checked = cards.map((card) => ({
      ...card,
      filters: this.validate(card.metric, card.scope, card.filters),
    }));
    for (const card of checked) {
      await this.metrics.checkFilters(projectId, card.metric, card.filters);
    }
    const rows = await this.cards.createMany(
      checked.map((card, position) => ({
        projectId,
        dashboardId: target.row.id,
        metric: card.metric,
        scope: card.scope,
        filters: card.filters,
        size: card.size,
        height: card.height,
        section: card.section,
        position,
      })),
    );
    return rows.map((row) => this.toResource(row));
  }

  /**
   * Delete every stored card of one dashboard: "Reset to default" (#Q2660).
   * The first dashboard is back on the computed board on the next load;
   * any other is empty.
   */
  async reset(projectId: number, dashboardId?: number): Promise<void> {
    const target = await this.dashboards.target(projectId, dashboardId);
    await this.cards.deleteMany(this.on(target));
  }

  /**
   * Remove one card from this project's board.
   */
  async remove(projectId: number, cardId: number): Promise<void> {
    const current = await this.own(projectId, cardId);
    await this.cards.deleteMany({ id: { eq: current.id } });
  }

  /**
   * Persist a new grid order.
   *
   * Takes the full id list rather than a moved-card delta: a partial list
   * cannot describe a reorder without the client and the server agreeing on
   * what happened to the cards it left out.
   */
  async reorder(
    projectId: number,
    dashboardId: number | undefined,
    ids: number[],
  ): Promise<void> {
    const target = await this.dashboards.target(projectId, dashboardId);
    const mine = await this.cards.findMany({
      where: this.on(target),
      columns: ["id"],
    });
    const owned = new Set(mine.map((it) => it.id));

    if (ids.length !== owned.size || ids.some((id) => !owned.has(id))) {
      throw new BadRequestError("Reorder must list every card exactly once");
    }

    await Promise.all(
      ids.map((id, position) =>
        this.cards.updateOne({ id: { eq: id } }, { position }),
      ),
    );
  }

  /**
   * The where clause of one dashboard's cards.
   *
   * The first dashboard's are its own and the project's cards with no
   * dashboard; while it is implicit that is every card of the project, since
   * no other dashboard exists for a card to name.
   */
  protected on(target: DashboardTarget) {
    if (!target.first) {
      return {
        projectId: { eq: target.projectId },
        dashboardId: { eq: target.row!.id },
      };
    }
    if (!target.row) {
      return { projectId: { eq: target.projectId } };
    }
    return {
      projectId: { eq: target.projectId },
      or: [
        { dashboardId: { eq: target.row.id } },
        { dashboardId: { isNull: true } },
      ],
    };
  }

  /**
   * One of this project's cards, or a 400 — never another project's.
   */
  protected async own(
    projectId: number,
    cardId: number,
  ): Promise<ProjectDashboardCard> {
    const row = await this.cards.findOne({
      where: { id: { eq: cardId }, projectId: { eq: projectId } },
    });
    if (!row) {
      throw new BadRequestError("Card not found");
    }
    return row;
  }

  /**
   * Everything that must be true before a card is stored: the metric exists,
   * it may be offered on a project board, it accepts this scope kind, and its
   * filters parse.
   *
   * The scope's own ids are proved against the project by the controller,
   * which is the only layer that knows which project the route named.
   */
  protected validate(
    metric: string,
    scope: DashboardScope,
    filters: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    const descriptor = this.catalog.find(metric);
    if (!descriptor) {
      throw new BadRequestError(`Unknown metric: ${metric}`);
    }
    if (!this.catalog.accepts(metric, scope.kind, "project")) {
      throw new BadRequestError(
        `Metric ${metric} does not accept a ${scope.kind} scope on a project board`,
      );
    }

    try {
      return this.catalog.parseFilters(metric, filters ?? {});
    } catch (error) {
      throw new BadRequestError(DashboardFilterRefusal.message(metric, error));
    }
  }

  /**
   * A stored row as the browser reads it.
   *
   * Filters are re-parsed on the way out. A card written before its metric's
   * vocabulary changed degrades to that metric's defaults rather than
   * reaching the UI as a shape nothing understands — one stale card must
   * never cost the board.
   */
  protected toResource(row: ProjectDashboardCard): DashboardCardResource {
    let filters: Record<string, unknown>;
    try {
      filters = this.catalog.readFilters(row.metric, row.filters);
    } catch {
      filters = this.catalog.find(row.metric)
        ? this.catalog.defaultFilters(row.metric)
        : {};
    }

    return {
      id: row.id,
      metric: row.metric,
      scope: row.scope,
      filters,
      size: row.size ?? 1,
      height: row.height ?? 1,
      section: row.section ?? undefined,
      position: row.position ?? 0,
      ...(this.catalog.find(row.metric)?.presentation === "card"
        ? {
            contentAt: row.contentAt ?? row.createdAt,
            verified: !!row.pinnedMessageId,
          }
        : {}),
    };
  }
}
