import { $inject, Alepha, z } from "alepha";
import { BadRequestError, NotFoundError } from "alepha/server";

import { AnalyticsBuckets } from "../planner/AnalyticsBuckets.ts";
import { AnalyticsFolds } from "../planner/AnalyticsFolds.ts";
import { AnalyticsTiers } from "../planner/AnalyticsTiers.ts";
import {
  type AnalyticsPlannedView,
  AnalyticsViewPlan,
} from "../planner/AnalyticsViewPlan.ts";
import { AnalyticsWindow } from "../planner/AnalyticsWindow.ts";
import { EventLogPlan } from "../planner/EventLogPlan.ts";
import {
  $analytics,
  type AnalyticsPrimitive,
} from "../primitives/$analytics.ts";
import { $eventLog, type EventLogPrimitive } from "../primitives/$eventLog.ts";
import type { AdminAnalyticsQuery } from "../schemas/adminAnalyticsQuerySchema.ts";
import type { AdminDatasetDescriptor } from "../schemas/adminDatasetSchema.ts";
import type { AdminDatasetView } from "../schemas/adminDatasetViewSchema.ts";
import type {
  AnalyticsQuery,
  AnalyticsResult,
} from "../schemas/analyticsQuerySchema.ts";
import type {
  AnalyticsEventLog,
  EventLogMeasure,
  EventLogQuery,
} from "../schemas/eventLogSchema.ts";

/**
 * Narrows this service to one slice of the data.
 *
 * A caller that may only ever see part of a dataset (one tenant, one app)
 * passes the dimension values that define its slice. Those values are forced
 * onto every query AND removed from the published descriptor, which is what
 * makes a generic UI safe on a scoped surface: a dimension the descriptor
 * never mentions cannot be grouped by, filtered on, or offered as a filter
 * value, without a single line of the UI knowing that a scope exists.
 *
 * The pin is therefore not a default the caller may override. It is a
 * vocabulary restriction: naming a pinned key in `where` or `groupBy` is a
 * `BadRequestError`, never a silent overwrite. Silently overwriting would
 * answer a question nobody asked, and it is the shape in which a scoped
 * surface leaks, the caller believes it filtered and it did not.
 */
export interface AdminAnalyticsScope {
  /**
   * Dimension values that define the caller's slice, e.g. `{ sigilId }`.
   */
  pin?: Record<string, string | number>;
}

/**
 * Read-only admin surface over every `$analytics()` dataset in the container.
 *
 * Enumeration goes through `alepha.primitives($analytics)`, the same call
 * `AnalyticsRollupJobs` uses, so a dataset declared anywhere is visible here
 * with no registration step. Key membership is validated against the
 * declaration before a query reaches the provider: the closed query language
 * is what makes a generic admin UI safe, and this service is where "closed"
 * is enforced for the keys the zod wire schema cannot know.
 *
 * Both methods take an optional {@link AdminAnalyticsScope}. Without one this
 * is the unrestricted admin surface it has always been; with one it is the
 * same surface narrowed to a slice, which is what lets an app expose the
 * query builder to a non-admin without a second implementation of the query
 * language to keep in step.
 */
export class AdminAnalyticsService {
  protected readonly alepha = $inject(Alepha);

  protected get primitives(): AnalyticsPrimitive[] {
    return this.alepha.primitives($analytics);
  }

  public listDatasets(scope?: AdminAnalyticsScope): AdminDatasetDescriptor[] {
    const pinned = Object.keys(scope?.pin ?? {});
    return [
      ...this.datasetDescriptors(pinned),
      ...this.eventLogDescriptors(pinned),
    ];
  }

  protected get eventLogs(): EventLogPrimitive[] {
    return this.alepha.primitives($eventLog);
  }

  /**
   * The measure an event log offers for its row count, beside one per
   * column.
   */
  public static readonly EVENTS_MEASURE = EventLogPlan.EVENTS_MEASURE;

  /**
   * Every event log, described in the shape a dataset is: its columns as
   * dimensions, the same columns as measures (`distinct` on every one, and
   * `sum`, `min` and `max` on a numeric one), `events` for the row count,
   * and its keep window as its one tier. That shape is what lets the
   * explorer offer it with no second set of screens.
   */
  protected eventLogDescriptors(pinned: string[]): AdminDatasetDescriptor[] {
    return this.eventLogs
      .filter((primitive) => {
        const columns = Object.keys(primitive.eventLog.schema.shape);
        return pinned.every((key) => columns.includes(key));
      })
      .map((primitive) => {
        const log = primitive.eventLog;
        const json = z.toJSONSchema(log.schema) as Record<string, any>;
        const properties = (json.properties ?? {}) as Record<string, any>;
        return {
          kind: "eventLog" as const,
          name: log.name,
          index: log.index,
          dimensions: this.withoutPinned(json, pinned),
          measures: {
            ...json,
            properties: {
              [AdminAnalyticsService.EVENTS_MEASURE]: { type: "integer" },
              ...properties,
            },
          },
          folds: EventLogPlan.folds(log),
          resolution: "1h",
          retention: [{ resolution: "1h", keep: log.keep }],
          view: this.publishedView(AnalyticsViewPlan.forEventLog(log), pinned),
        };
      });
  }

  protected datasetDescriptors(pinned: string[]): AdminDatasetDescriptor[] {
    return this.primitives
      .filter((primitive) => this.narrowable(primitive, pinned))
      .map((primitive) => {
        const dataset = primitive.dataset;
        return {
          name: dataset.name,
          index: dataset.index,
          dimensions: this.withoutPinned(
            z.toJSONSchema(dataset.dimensions) as Record<string, any>,
            pinned,
          ),
          measures: z.toJSONSchema(dataset.measures) as Record<string, any>,
          folds: Object.fromEntries(
            Object.keys(dataset.measures.shape).map((measure) => [
              measure,
              AnalyticsFolds.of(dataset, measure),
            ]),
          ),
          kind: "dataset" as const,
          resolution: AnalyticsBuckets.resolutionOf(dataset),
          retention: AnalyticsTiers.of(dataset),
          view: this.publishedView(
            AnalyticsViewPlan.forDataset(dataset),
            pinned,
          ),
        };
      });
  }

  /**
   * The view of one dataset as `scope` may see it. A dataset the scope
   * cannot narrow, and one kept off the page, are answered as unknown.
   */
  public viewOf(
    name: string,
    scope?: AdminAnalyticsScope,
  ): AnalyticsPlannedView {
    const pinned = Object.keys(scope?.pin ?? {});
    const dataset = this.primitives.find((it) => it.dataset.name === name);
    const log = this.eventLogs.find((it) => it.eventLog.name === name);
    let view: AnalyticsPlannedView | undefined;
    if (dataset) {
      view = this.narrowable(dataset, pinned)
        ? AnalyticsViewPlan.forDataset(dataset.dataset)
        : undefined;
    } else if (log) {
      const columns = Object.keys(log.eventLog.schema.shape);
      view = pinned.every((key) => columns.includes(key))
        ? AnalyticsViewPlan.forEventLog(log.eventLog)
        : undefined;
    }
    const narrowed = view && AnalyticsViewPlan.withoutPinned(view, pinned);
    if (!narrowed) {
      throw new NotFoundError(`Unknown analytics dataset '${name}'.`);
    }
    return narrowed;
  }

  /**
   * A view on the wire: what the page draws, without the functions and the
   * filters behind it.
   */
  protected publishedView(
    planned: AnalyticsPlannedView | undefined,
    pinned: string[],
  ): AdminDatasetView | null {
    const view = planned && AnalyticsViewPlan.withoutPinned(planned, pinned);
    if (!view) return null;
    return {
      title: view.title,
      unit: view.unit,
      order: view.order,
      metrics: view.metrics.map((metric) => ({
        key: metric.key,
        label: metric.label,
        format: metric.format,
        rank: metric.rank,
        rate: metric.per !== undefined,
      })),
      dimensions: view.dimensions.map((dimension) => ({
        key: dimension.key,
        label: dimension.label,
        format: dimension.format,
        table: dimension.table ?? false,
      })),
      top: view.top,
      alert: view.alert && {
        by: view.alert.by,
        label: view.alert.label,
        ok: view.alert.ok,
      },
    };
  }

  public async queryDataset(
    name: string,
    query: AdminAnalyticsQuery,
    scope?: AdminAnalyticsScope,
  ): Promise<AnalyticsResult> {
    const pin = scope?.pin ?? {};
    const pinned = Object.keys(pin);
    const log = this.eventLogs.find((p) => p.eventLog.name === name);
    if (log && !this.primitives.some((p) => p.dataset.name === name)) {
      return this.queryEventLog(log, query, pin);
    }
    const primitive = this.primitives.find((p) => p.dataset.name === name);
    // A dataset the pin cannot narrow is answered as unknown rather than as
    // forbidden, because `listDatasets` never offered it: from this caller's
    // vocabulary it genuinely does not exist, and saying "exists but not for
    // you" would publish the shape of everything the scope hides.
    if (!primitive || !this.narrowable(primitive, pinned)) {
      throw new NotFoundError(`Unknown analytics dataset '${name}'.`);
    }
    this.assertKeysDeclared(primitive, query, pinned);
    try {
      AnalyticsWindow.assertValid(query as AnalyticsQuery);
    } catch (error) {
      throw new BadRequestError(
        error instanceof Error ? error.message : String(error),
      );
    }
    // `assertKeysDeclared` refused any fold the dataset does not declare,
    // so `distinct` and `count` cannot reach a dataset.
    const checked = query as AnalyticsQuery;
    if (pinned.length === 0) {
      return primitive.query(checked);
    }
    // The pin goes on last, but nothing it could overwrite survived
    // `assertKeysDeclared`, a caller that named a pinned key was already
    // refused, so this spread can only ever add.
    return primitive.query({ ...checked, where: { ...checked.where, ...pin } });
  }

  /**
   * An admin query against an event log: the descriptor's vocabulary
   * (`{ measure: fold | fold[] }`) turned into the log's own selections,
   * under the same key rule a dataset follows (one fold: the measure's name;
   * several: `<measure>_<fold>`).
   */
  protected async queryEventLog(
    primitive: EventLogPrimitive,
    query: AdminAnalyticsQuery,
    pin: Record<string, string | number>,
  ): Promise<AnalyticsResult> {
    const log = primitive.eventLog;
    const pinned = Object.keys(pin);
    const columns = new Set(
      Object.keys(log.schema.shape).filter((key) => !pinned.includes(key)),
    );
    const descriptor = this.eventLogDescriptors(pinned).find(
      (it) => it.name === log.name,
    );
    if (!descriptor) {
      throw new NotFoundError(`Unknown analytics dataset '${log.name}'.`);
    }
    for (const key of Object.keys(query.where ?? {})) {
      if (!columns.has(key)) {
        throw new BadRequestError(
          pinned.includes(key)
            ? `'${key}' is pinned by this surface and cannot be set.`
            : `'${key}' is not a column of '${log.name}'.`,
        );
      }
    }
    for (const key of query.groupBy ?? []) {
      if (!columns.has(key) && !EventLogPlan.isGrain(key)) {
        throw new BadRequestError(`Cannot group by '${key}' on '${log.name}'.`);
      }
    }
    const select: Record<string, EventLogMeasure> = {};
    for (const [measure, value] of Object.entries(query.select)) {
      const folds = Array.isArray(value) ? value : [value];
      const declared = descriptor.folds[measure];
      if (!declared) {
        throw new BadRequestError(
          `'${measure}' is not a measure of '${log.name}'.`,
        );
      }
      for (const fold of folds) {
        if (!declared.includes(fold)) {
          throw new BadRequestError(
            `'${measure}' of '${log.name}' does not fold '${fold}'.`,
          );
        }
        const key = Array.isArray(value) ? `${measure}_${fold}` : measure;
        select[key] =
          measure === AdminAnalyticsService.EVENTS_MEASURE
            ? { count: "*" }
            : ({ [fold]: measure } as EventLogMeasure);
      }
    }
    // A boolean column is answered as text below, so a filter names it as text.
    const booleans = this.booleanColumns(log);
    const translated: EventLogQuery = {
      since: query.since,
      until: query.until,
      from: query.from,
      to: query.to,
      where: { ...this.booleanFilter(query.where, booleans), ...pin },
      groupBy: query.groupBy,
      select,
      orderBy: query.orderBy,
      limit: query.limit,
    };
    try {
      EventLogPlan.selections(log, translated);
    } catch (error) {
      throw new BadRequestError(
        error instanceof Error ? error.message : String(error),
      );
    }
    const result = await primitive.query(translated);
    return {
      rows: result.rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            typeof value === "boolean" ? String(value) : value,
          ]),
        ),
      ),
      estimated: false,
    };
  }

  protected booleanColumns(log: AnalyticsEventLog): string[] {
    const json = z.toJSONSchema(log.schema) as Record<string, any>;
    return Object.entries((json.properties ?? {}) as Record<string, any>)
      .filter(([, it]) => (it?.type ?? it?.anyOf?.[0]?.type) === "boolean")
      .map(([name]) => name);
  }

  protected booleanFilter(
    where: AdminAnalyticsQuery["where"],
    booleans: string[],
  ): AdminAnalyticsQuery["where"] {
    const typed = (value: string | number) =>
      (value === "true"
        ? true
        : value === "false"
          ? false
          : value) as unknown as string;
    return Object.fromEntries(
      Object.entries(where ?? {}).map(([name, filter]) => {
        if (!booleans.includes(name)) return [name, filter];
        return [
          name,
          typeof filter === "object"
            ? { inArray: filter.inArray.map(typed) }
            : typed(filter),
        ];
      }),
    );
  }

  /**
   * Whether every pinned dimension is one this dataset actually declares.
   *
   * A dataset with no such column cannot be narrowed to the caller's slice,
   * so the only safe answers are to hide it or to serve it whole. It is
   * hidden: the alternative hands a scoped caller the entire dataset the one
   * time the scope was needed most.
   */
  protected narrowable(
    primitive: AnalyticsPrimitive,
    pinned: string[],
  ): boolean {
    const dimensions = Object.keys(primitive.dataset.dimensions.shape);
    return pinned.every((key) => dimensions.includes(key));
  }

  /**
   * The dimensions JSON Schema with the pinned keys taken out, so the scope
   * is invisible rather than merely discouraged.
   *
   * Returns the schema untouched when nothing is pinned: the admin surface
   * must keep publishing byte-identical descriptors.
   */
  protected withoutPinned(
    schema: Record<string, any>,
    pinned: string[],
  ): Record<string, any> {
    if (pinned.length === 0) {
      return schema;
    }
    const properties = { ...schema.properties };
    for (const key of pinned) {
      delete properties[key];
    }
    const next: Record<string, any> = { ...schema, properties };
    if (Array.isArray(schema.required)) {
      next.required = schema.required.filter(
        (key: string) => !pinned.includes(key),
      );
    }
    return next;
  }

  /**
   * Refuses keys the dataset never declared. `minute`, `hour` and `day` are
   * the pseudo-dimensions every dataset can group by.
   *
   * A pinned key is treated as undeclared, which is what collapses the whole
   * scope check into one filter: the caller's vocabulary is exactly what the
   * descriptor published, so `where` and `groupBy` are both refused on a
   * pinned dimension without either loop knowing about scopes. The message
   * says pinned rather than unknown, because the key IS a real dimension and
   * an operator reading a 400 deserves the true reason.
   */
  protected assertKeysDeclared(
    primitive: AnalyticsPrimitive,
    query: AdminAnalyticsQuery,
    pinned: string[] = [],
  ): void {
    const dimensions = new Set(
      Object.keys(primitive.dataset.dimensions.shape).filter(
        (key) => !pinned.includes(key),
      ),
    );
    const measures = Object.keys(primitive.dataset.measures.shape);
    const reason = (key: string) =>
      pinned.includes(key)
        ? `'${key}' is pinned by this surface and cannot be set.`
        : `'${key}' is not a dimension of '${primitive.dataset.name}'.`;

    for (const key of Object.keys(query.where ?? {})) {
      if (!dimensions.has(key)) {
        throw new BadRequestError(reason(key));
      }
    }
    for (const key of query.groupBy ?? []) {
      if (
        !dimensions.has(key) &&
        key !== "minute" &&
        key !== "hour" &&
        key !== "day"
      ) {
        throw new BadRequestError(
          pinned.includes(key)
            ? reason(key)
            : `Cannot group by '${key}' on '${primitive.dataset.name}'.`,
        );
      }
    }
    for (const [key, value] of Object.entries(query.select)) {
      if (!measures.includes(key)) {
        throw new BadRequestError(
          `'${key}' is not a measure of '${primitive.dataset.name}'.`,
        );
      }
      const declared = AnalyticsFolds.of(primitive.dataset, key);
      for (const fold of Array.isArray(value) ? value : [value]) {
        if (!(declared as string[]).includes(fold)) {
          throw new BadRequestError(
            `'${key}' of '${primitive.dataset.name}' does not fold '${fold}'.`,
          );
        }
      }
    }
  }
}
