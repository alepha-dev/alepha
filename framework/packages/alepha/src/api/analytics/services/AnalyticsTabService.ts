import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import { analyticsTabEntity } from "../entities/analyticsTabEntity.ts";
import type { AnalyticsTabResource } from "../schemas/analyticsTabSchema.ts";
import type { SaveAnalyticsTab } from "../schemas/saveAnalyticsTabSchema.ts";
import { AdminAnalyticsService } from "./AdminAnalyticsService.ts";

/**
 * The questions saved on the analytics page, shared by everyone who can
 * read it.
 */
export class AnalyticsTabService {
  /**
   * More than a row of tabs can hold.
   */
  public static readonly MAX_TABS = 50;

  protected readonly tabs = $repository(analyticsTabEntity);
  protected readonly analytics = $inject(AdminAnalyticsService);

  /**
   * In the order they were saved, those that name something the app no
   * longer declares included.
   */
  public async list(): Promise<AnalyticsTabResource[]> {
    return await this.tabs.findMany({
      orderBy: [
        { column: "createdAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      limit: AnalyticsTabService.MAX_TABS,
    });
  }

  public async create(
    tab: SaveAnalyticsTab,
    options: { userId?: string } = {},
  ): Promise<AnalyticsTabResource> {
    this.assertAskable(tab);
    if ((await this.tabs.count()) >= AnalyticsTabService.MAX_TABS) {
      throw new BadRequestError(
        `There are already ${AnalyticsTabService.MAX_TABS} tabs.`,
      );
    }
    return await this.tabs.create({
      ...tab,
      filters: tab.filters ?? {},
      createdBy: options.userId,
    });
  }

  public async update(
    id: string,
    tab: SaveAnalyticsTab,
  ): Promise<AnalyticsTabResource> {
    this.assertAskable(tab);
    await this.assertExists(id);
    return await this.tabs.updateById(id, {
      ...tab,
      filters: tab.filters ?? {},
    });
  }

  public async delete(id: string): Promise<void> {
    await this.assertExists(id);
    await this.tabs.deleteById(id);
  }

  protected async assertExists(id: string): Promise<void> {
    if (!(await this.tabs.findOne({ where: { id: { eq: id } } }))) {
      throw new NotFoundError("This tab does not exist.");
    }
  }

  /**
   * A question the page cannot ask is refused here, rather than saved as a
   * tab that never answers.
   */
  protected assertAskable(tab: SaveAnalyticsTab): void {
    const view = this.analytics
      .listDatasets()
      .find((it) => it.name === tab.dataset)?.view;
    if (!view) {
      throw new BadRequestError(`There is no dataset '${tab.dataset}'.`);
    }
    if (!view.metrics.some((it) => it.key === tab.metric)) {
      throw new BadRequestError(
        `'${tab.dataset}' has no metric '${tab.metric}'.`,
      );
    }
    for (const by of [tab.dimension, ...Object.keys(tab.filters ?? {})]) {
      if (!view.dimensions.some((it) => it.key === by)) {
        throw new BadRequestError(`'${tab.dataset}' has no dimension '${by}'.`);
      }
    }
  }
}
