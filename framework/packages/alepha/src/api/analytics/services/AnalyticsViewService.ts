import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { BadRequestError } from "alepha/server";

import { AnalyticsBuckets } from "../planner/AnalyticsBuckets.ts";
import { AnalyticsFolds } from "../planner/AnalyticsFolds.ts";
import type {
  AnalyticsPlannedMetric,
  AnalyticsPlannedTerm,
  AnalyticsPlannedView,
  AnalyticsViewWhere,
} from "../planner/AnalyticsViewPlan.ts";
import {
  type AnalyticsViewBounds,
  AnalyticsViewWindow,
} from "../planner/AnalyticsViewWindow.ts";
import type { AdminAnalyticsQuery } from "../schemas/adminAnalyticsQuerySchema.ts";
import type { AdminAnalyticsViewQuery } from "../schemas/adminAnalyticsViewQuerySchema.ts";
import type { AdminAnalyticsViewResult } from "../schemas/adminAnalyticsViewResultSchema.ts";
import type { AnalyticsResult } from "../schemas/analyticsQuerySchema.ts";
import {
  type AdminAnalyticsScope,
  AdminAnalyticsService,
} from "./AdminAnalyticsService.ts";

type Key = string | number | null;
type Figure = number | null;
type List = AdminAnalyticsViewResult["lists"][number];
type ListQuery = NonNullable<AdminAnalyticsViewQuery["lists"]>[number];

/**
 * The values of some terms for one group: a bucket, a dimension value, or
 * everything.
 */
type Terms = (term: AnalyticsPlannedTerm) => Figure;

/**
 * What one answer shares between its parts.
 */
interface Reading {
  name: string;
  view: AnalyticsPlannedView;
  window: AnalyticsViewWindow;
  where: AnalyticsViewWhere;
  scope?: AdminAnalyticsScope;
  /**
   * The queries already sent, so two parts asking the same thing send one.
   */
  sent: Map<string, Promise<AnalyticsResult>>;
  /**
   * Every term of the page that adds up from bucket to bucket, read together.
   */
  added: AnalyticsPlannedTerm[];
  estimated: boolean;
}

/**
 * Terms read under one filter.
 */
interface Filter {
  where: AnalyticsViewWhere;
  terms: AnalyticsPlannedTerm[];
}

/**
 * Filters answered by one query.
 */
interface Batch {
  filters: Filter[];
  /**
   * Every value any of the filters names.
   */
  where: AnalyticsViewWhere;
  /**
   * The dimensions the filters differ on, which the query also groups by.
   */
  apart: string[];
}

interface ReadOptions {
  bounds: AnalyticsViewBounds;
  where?: AnalyticsViewWhere;
  groupBy?: string[];
  /**
   * Keeps the groups with the largest first term.
   */
  largest?: number;
}

/**
 * Answers a page of the analytics view: figures, their change, a series,
 * lists with names, and the alert.
 *
 * It holds no query of its own: every read goes through
 * `AdminAnalyticsService.queryDataset`, so a scope's pin applies to all of
 * them.
 */
export class AnalyticsViewService {
  /**
   * The most values of one dimension a list is ranked over.
   */
  public static readonly MAX_VALUES = 1000;

  /**
   * How far before a comparison a dataset must have recorded something, for
   * the comparison to be fair.
   */
  public static readonly LOOKBACK_DAYS = 30;

  protected readonly log = $logger();
  protected readonly admin = $inject(AdminAnalyticsService);
  protected readonly dateTime = $inject(DateTimeProvider);

  public async read(
    name: string,
    query: AdminAnalyticsViewQuery,
    scope?: AdminAnalyticsScope,
  ): Promise<AdminAnalyticsViewResult> {
    const view = this.admin.viewOf(name, scope);
    const window = new AnalyticsViewWindow(
      query.range,
      this.dateTime.nowMillis(),
    );
    const metrics = (query.metrics ?? []).map((key) => this.metric(view, key));
    const series = query.series ? this.metric(view, query.series) : undefined;
    for (const list of query.lists ?? []) this.assertListed(view, list);
    const reading: Reading = {
      name,
      view,
      window,
      where: query.where ?? {},
      scope,
      sent: new Map(),
      added: [...metrics, ...(series ? [series] : [])]
        .flatMap((metric) => this.terms(metric))
        .filter((term) => this.adds(term)),
      estimated: false,
    };

    const recorded = await this.recorded(reading);
    const [figures, answered, lists, alert] = await Promise.all([
      this.figures(reading, metrics, recorded.compared),
      series ? this.series(reading, series, recorded) : undefined,
      Promise.all((query.lists ?? []).map((list) => this.list(reading, list))),
      query.alert && view.alert ? this.alert(reading) : undefined,
    ]);
    const filters = Object.entries(reading.where).flatMap(([by, values]) =>
      values.map((key) => ({ by, key, label: null as string | null })),
    );
    await this.name(view, [
      ...lists.flatMap((list) =>
        list.rows.map((row) => ({ by: list.by, target: row })),
      ),
      ...filters.map((filter) => ({ by: filter.by, target: filter })),
      ...(alert && view.alert?.by
        ? alert.values.map((it) => ({
            by: view.alert?.by as string,
            target: it,
          }))
        : []),
    ]);
    return {
      buckets: window.buckets,
      partial: window.partial,
      missing: recorded.missing,
      compared: recorded.compared,
      estimated: reading.estimated,
      metrics: figures,
      series: answered,
      lists,
      filters,
      alert,
    };
  }

  // -------------------------------------------------------------------------
  // What was recorded

  /**
   * Which buckets hold no row at all, whatever the filters, and whether the
   * two periods compare.
   *
   * They compare when something was recorded before the first of them began,
   * so neither covers the days before the dataset existed or the ones its
   * retention deleted, and when a continuous dataset has no hole in the
   * buckets compared.
   */
  protected async recorded(
    reading: Reading,
  ): Promise<{ missing: string[]; compared: boolean }> {
    const { window, view } = reading;
    const start = AnalyticsBuckets.day(window.previous[0]);
    const days = await this.present(reading, "day", {
      since: AnalyticsBuckets.shiftDays(
        start,
        -AnalyticsViewService.LOOKBACK_DAYS,
      ),
    });
    const before = [...days].some((day) => day < start);
    if (!view.continuous) {
      return { missing: [], compared: before && window.complete > 0 };
    }
    const present =
      window.grain === "day"
        ? days
        : await this.present(reading, "hour", window.both);
    const holes = (buckets: string[]) =>
      buckets
        .slice(0, window.complete)
        .filter((bucket) => !present.has(bucket));
    const missing = holes(window.buckets);
    return {
      missing,
      compared:
        before &&
        window.complete > 0 &&
        missing.length === 0 &&
        holes(window.previous).length === 0,
    };
  }

  protected async present(
    reading: Reading,
    grain: "hour" | "day",
    bounds: AnalyticsViewBounds,
  ): Promise<Set<string>> {
    const groups = await this.groups(reading, [reading.view.rows], {
      bounds,
      where: {},
      groupBy: [grain],
    });
    return new Set(groups.map((group) => String(group.keys[0])));
  }

  // -------------------------------------------------------------------------
  // Figures and series

  protected async figures(
    reading: Reading,
    metrics: AnalyticsPlannedMetric[],
    compared: boolean,
  ): Promise<AdminAnalyticsViewResult["metrics"]> {
    const { window } = reading;
    if (metrics.length === 0) return [];
    const terms = metrics.flatMap((metric) => this.terms(metric));
    const [whole, done, before] = await Promise.all([
      this.totals(reading, terms, "whole"),
      compared ? this.totals(reading, terms, "done") : undefined,
      compared ? this.totals(reading, terms, "before") : undefined,
    ]);
    return metrics.map((metric) => ({
      key: metric.key,
      value: this.figure(metric, whole),
      change:
        done && before && window.complete > 0
          ? this.change(
              metric,
              this.figure(metric, done),
              this.figure(metric, before),
            )
          : null,
    }));
  }

  protected change(
    metric: AnalyticsPlannedMetric,
    current: Figure,
    before: Figure,
  ): Figure {
    if (current === null || before === null) return null;
    if (metric.format === "percent") return current - before;
    return before === 0 ? null : (current - before) / Math.abs(before);
  }

  protected async series(
    reading: Reading,
    metric: AnalyticsPlannedMetric,
    recorded: { missing: string[]; compared: boolean },
  ): Promise<AdminAnalyticsViewResult["series"]> {
    const { window } = reading;
    const buckets = await this.byBucket(reading, this.terms(metric));
    return {
      metric: metric.key,
      values: this.points(metric, buckets, window, recorded.missing),
      previous: recorded.compared
        ? window.previous.map((bucket) =>
            this.figure(metric, this.at(buckets, bucket)),
          )
        : undefined,
    };
  }

  /**
   * One figure per bucket of the period: `null` in a hole and in the hours
   * still to come.
   */
  protected points(
    metric: AnalyticsPlannedMetric,
    buckets: Map<string, Terms>,
    window: AnalyticsViewWindow,
    missing: string[],
  ): Figure[] {
    return window.buckets.map((bucket, index) =>
      index > window.complete || missing.includes(bucket)
        ? null
        : this.figure(metric, this.at(buckets, bucket)),
    );
  }

  protected at(buckets: Map<string, Terms>, bucket: string): Terms {
    return buckets.get(bucket) ?? (() => null);
  }

  /**
   * Terms per bucket over both periods.
   */
  protected async byBucket(
    reading: Reading,
    terms: AnalyticsPlannedTerm[],
  ): Promise<Map<string, Terms>> {
    const added = terms.every((term) => this.adds(term));
    const groups = await this.groups(reading, added ? reading.added : terms, {
      bounds: reading.window.both,
      groupBy: [reading.window.grain],
    });
    return new Map(groups.map((it) => [String(it.keys[0]), it.terms]));
  }

  /**
   * Terms over a stretch of buckets. A sum, a count or an extreme adds up
   * from the buckets already read; a distinct count and a last value do not,
   * so they are asked for.
   */
  protected async totals(
    reading: Reading,
    terms: AnalyticsPlannedTerm[],
    stretch: "whole" | "done" | "before",
  ): Promise<Terms> {
    const { window } = reading;
    const direct = terms.filter((term) => !this.adds(term));
    const added = terms.filter((term) => this.adds(term));
    const [groups, buckets] = await Promise.all([
      direct.length > 0
        ? this.groups(reading, direct, { bounds: window[stretch] })
        : [],
      added.length > 0 ? this.byBucket(reading, added) : undefined,
    ]);
    const keys =
      stretch === "whole"
        ? window.buckets
        : (stretch === "done" ? window.buckets : window.previous).slice(
            0,
            window.complete,
          );
    return (term) => {
      if (!this.adds(term)) return groups[0]?.terms(term) ?? null;
      return keys.reduce<Figure>(
        (total, bucket) =>
          this.add(term, total, buckets?.get(bucket)?.(term) ?? null),
        null,
      );
    };
  }

  // -------------------------------------------------------------------------
  // Lists

  protected async list(reading: Reading, query: ListQuery): Promise<List> {
    const { view, window } = reading;
    const metric = this.metric(view, query.metric);
    const others = (query.metrics ?? []).map((key) => this.metric(view, key));
    // A list ignores its own filter, so another value can be picked.
    const { [query.by]: _own, ...rest } = reading.where;
    const where = query.narrow ? reading.where : rest;
    const max = AnalyticsViewService.MAX_VALUES;
    const leading =
      metric.per && metric.rank !== "count" ? metric.per : metric.value;

    // What the ranking is read with comes in the same query as the ranking.
    const terms = [metric, ...others].flatMap((it) => this.terms(it));
    const filter = JSON.stringify(leading.where);
    const beside = terms.filter((it) => JSON.stringify(it.where) === filter);
    const apart = terms.filter((it) => !beside.includes(it));
    const candidates = await this.groups(reading, [leading, ...beside], {
      bounds: window.whole,
      where,
      groupBy: [query.by],
      largest: max,
    });
    const capped = candidates.length >= max;
    // Capped, a value has to be one a filter can name: see `stored`.
    const keys = candidates
      .map((group) => group.keys[0])
      .filter((key) => !capped || key !== null);
    const [groups, total] = await Promise.all([
      apart.length > 0 && keys.length > 0
        ? this.groups(reading, apart, {
            bounds: window.whole,
            where: capped ? { ...where, [query.by]: this.stored(keys) } : where,
            groupBy: [query.by],
          })
        : [],
      metric.per
        ? undefined
        : this.groups(reading, [metric.value], { bounds: window.whole, where }),
    ]);
    const ranking = new Map(candidates.map((it) => [it.keys[0], it.terms]));
    const byKey = new Map(groups.map((it) => [it.keys[0], it.terms]));

    const ranked = keys
      .map((key) => {
        const read: Terms = (term) =>
          ranking.get(key)?.(term) ?? byKey.get(key)?.(term) ?? null;
        return {
          key,
          read,
          value: this.figure(metric, read),
          lead: this.term(leading, read) ?? 0,
        };
      })
      .filter((row) => row.value !== null && (metric.per || row.value !== 0))
      .filter((row) => metric.rank !== "count" || row.lead !== 0);
    if (metric.rank === "highest" || metric.rank === "lowest") {
      const sign = metric.rank === "highest" ? -1 : 1;
      ranked.sort(
        (a, b) => sign * ((a.value ?? 0) - (b.value ?? 0)) || b.lead - a.lead,
      );
    } else {
      ranked.sort((a, b) => b.lead - a.lead);
    }
    const shown = ranked.slice(0, query.limit);
    const trends = query.trend
      ? await this.trends(
          reading,
          metric,
          query.by,
          shown.map((row) => row.key),
          where,
        )
      : undefined;

    return {
      by: query.by,
      metric: metric.key,
      size: ranked.length,
      more: capped,
      total: total
        ? (this.figure(metric, total[0]?.terms ?? (() => null)) ?? 0)
        : undefined,
      rows: shown.map((row) => ({
        key: row.key,
        label: null,
        value: row.value,
        count: metric.per ? this.term(metric.value, row.read) : undefined,
        per: metric.per ? this.term(metric.per, row.read) : undefined,
        values:
          others.length > 0
            ? Object.fromEntries(
                others.map((it) => [it.key, this.figure(it, row.read)]),
              )
            : undefined,
        trend: trends?.get(row.key),
      })),
    };
  }

  protected async trends(
    reading: Reading,
    metric: AnalyticsPlannedMetric,
    by: string,
    keys: Key[],
    where: AnalyticsViewWhere,
  ): Promise<Map<Key, Figure[]>> {
    const { window } = reading;
    const values = this.stored(keys);
    const groups =
      values.length > 0
        ? await this.groups(reading, this.terms(metric), {
            bounds: window.whole,
            where: { ...where, [by]: values },
            groupBy: [by, window.grain],
          })
        : [];
    const byKey = new Map<Key, Map<string, Terms>>();
    for (const group of groups) {
      const buckets = byKey.get(group.keys[0]) ?? new Map<string, Terms>();
      buckets.set(String(group.keys[1]), group.terms);
      byKey.set(group.keys[0], buckets);
    }
    return new Map(
      keys.map((key) => [
        key,
        this.points(metric, byKey.get(key) ?? new Map(), window, []),
      ]),
    );
  }

  /**
   * The values a filter can name: a row with none cannot be asked for.
   */
  protected stored(keys: Key[]): Array<string | number> {
    return keys.filter((key) => key !== null);
  }

  // -------------------------------------------------------------------------
  // Alert

  protected async alert(
    reading: Reading,
  ): Promise<AdminAnalyticsViewResult["alert"]> {
    const alert = reading.view.alert;
    if (!alert) return undefined;
    const metric = this.metric(reading.view, alert.metric);
    const now = reading.window.now;
    const groups = await this.groups(reading, this.terms(metric), {
      bounds:
        alert.over === "day"
          ? { since: AnalyticsBuckets.bucket(now, "1d") }
          : { from: new Date(now - 2 * 3_600_000).toISOString() },
      where: {},
      groupBy: alert.by ? [alert.by] : undefined,
    });
    const values = groups.map((group) => {
      const value = this.figure(metric, group.terms);
      return {
        key: group.keys[0] ?? null,
        label: null,
        value,
        firing:
          value !== null &&
          ((alert.below !== undefined && value < alert.below) ||
            (alert.above !== undefined && value > alert.above)),
      };
    });
    return { count: values.filter((it) => it.firing).length, values };
  }

  // -------------------------------------------------------------------------
  // Names

  /**
   * Fills in the label of every value, asking each dimension's `resolve`
   * once. A value nobody names keeps the text it is stored as.
   */
  protected async name(
    view: AnalyticsPlannedView,
    entries: Array<{ by: string; target: { key: Key; label: string | null } }>,
  ): Promise<void> {
    const dimensions = new Set(entries.map((entry) => entry.by));
    await Promise.all(
      [...dimensions].map(async (by) => {
        const targets = entries
          .filter((entry) => entry.by === by)
          .map((entry) => entry.target)
          .filter((target) => target.key !== null && target.key !== "");
        const keys = [...new Set(targets.map((it) => String(it.key)))];
        const dimension = view.dimensions.find((it) => it.key === by);
        const known = dimension?.values ?? {};
        const asked = keys.filter((key) => !Object.hasOwn(known, key));
        let resolved: Record<string, string> = {};
        if (dimension?.resolve && asked.length > 0) {
          try {
            resolved = await dimension.resolve(asked);
          } catch (error) {
            this.log.warn(
              `Could not name the values of '${by}'; they are shown as stored`,
              error as Error,
            );
          }
        }
        for (const target of targets) {
          const key = String(target.key);
          target.label =
            (Object.hasOwn(known, key) ? known[key] : resolved[key]) || key;
        }
      }),
    );
  }

  // -------------------------------------------------------------------------
  // Terms

  protected terms(metric: AnalyticsPlannedMetric): AnalyticsPlannedTerm[] {
    return metric.per ? [metric.value, metric.per] : [metric.value];
  }

  /**
   * Whether the term over a period adds up from the term over its buckets.
   */
  protected adds(term: AnalyticsPlannedTerm): boolean {
    return term.fold !== "distinct" && term.fold !== "last";
  }

  /**
   * Two values of a term that adds up.
   */
  protected add(
    term: AnalyticsPlannedTerm,
    left: Figure,
    right: Figure,
  ): Figure {
    const fold = term.fold === "min" || term.fold === "max" ? term.fold : "sum";
    return AnalyticsFolds.combine(fold, left, right);
  }

  /**
   * A metric from its terms. A quotient with nothing to divide by has no
   * figure, and one whose rows were all left out by the filter is zero.
   */
  protected figure(metric: AnalyticsPlannedMetric, read: Terms): Figure {
    const value = this.term(metric.value, read);
    if (!metric.per) return value === null ? null : value * metric.scale;
    const per = this.term(metric.per, read);
    if (!per) return null;
    return ((value ?? 0) / per) * metric.scale;
  }

  /**
   * A term without a row counts zero, except an extreme or a last value,
   * which has none.
   */
  protected term(term: AnalyticsPlannedTerm, read: Terms): Figure {
    const value = read(term);
    if (value !== null) return value;
    return ["min", "max", "last"].includes(term.fold) ? null : 0;
  }

  /**
   * Reads terms, one query per batch of filters, and joins the answers on the
   * group.
   */
  protected async groups(
    reading: Reading,
    terms: AnalyticsPlannedTerm[],
    options: ReadOptions,
  ): Promise<Array<{ keys: Key[]; terms: Terms }>> {
    const groupBy = options.groupBy ?? [];
    const joined = new Map<
      string,
      { keys: Key[]; values: Map<string, Figure> }
    >();
    const batches = this.batches(this.filters(reading, terms, options));
    await Promise.all(
      batches.map(async (batch) => {
        const all = batch.filters.flatMap((filter) => filter.terms);
        const select: Record<string, AnalyticsPlannedTerm["fold"][]> = {};
        for (const { measure, fold } of all) {
          const folds = (select[measure] ??= []);
          if (!folds.includes(fold)) folds.push(fold);
        }
        const [first] = all;
        const result = await this.send(reading, {
          ...options.bounds,
          where: Object.fromEntries(
            Object.entries(batch.where).map(([key, inArray]) => [
              key,
              { inArray },
            ]),
          ),
          groupBy: [...new Set([...groupBy, ...batch.apart])],
          select,
          ...(options.largest
            ? {
                orderBy: {
                  key: `${first.measure}_${first.fold}`,
                  direction: "desc" as const,
                },
                limit: options.largest,
              }
            : {}),
        });
        for (const row of result.rows) {
          const keys = groupBy.map((name) => row[name] ?? null);
          const id = JSON.stringify(keys);
          for (const filter of batch.filters) {
            const kept = batch.apart.every((name) =>
              filter.where[name].some(
                (value) => String(value) === String(row[name]),
              ),
            );
            if (!kept) continue;
            const group = joined.get(id) ?? { keys, values: new Map() };
            joined.set(id, group);
            for (const term of filter.terms) {
              const value = AnalyticsFolds.reading(
                row[`${term.measure}_${term.fold}`],
              );
              const known = group.values.get(this.id(term)) ?? null;
              group.values.set(
                this.id(term),
                this.adds(term) ? this.add(term, known, value) : value,
              );
            }
          }
        }
      }),
    );
    return [...joined.values()].map((group) => ({
      keys: group.keys,
      terms: (term) => group.values.get(this.id(term)) ?? null,
    }));
  }

  /**
   * The terms under each distinct filter, joined with the page's own. A term
   * no value satisfies is left out.
   */
  protected filters(
    reading: Reading,
    terms: AnalyticsPlannedTerm[],
    options: ReadOptions,
  ): Filter[] {
    const filters = new Map<string, Filter>();
    for (const term of terms) {
      const where = this.intersect(options.where ?? reading.where, term.where);
      if (!where) continue;
      const id = JSON.stringify(where);
      const filter = filters.get(id) ?? { where, terms: [] };
      if (!filter.terms.some((it) => this.id(it) === this.id(term))) {
        filter.terms.push(term);
      }
      filters.set(id, filter);
    }
    return [...filters.values()];
  }

  /**
   * Gathers the filters one query can answer: those over the same dimensions,
   * read together for every value any of them names, grouped by the
   * dimensions they differ on and added up here.
   *
   * Only filters naming the same dimensions, so a group splits into no more
   * rows than the view lists values. Beside a filter that leaves a dimension
   * free, such as a page, it would split into every value stored.
   */
  protected batches(filters: Filter[]): Batch[] {
    const batches = new Map<string, Filter[]>();
    for (const filter of filters) {
      const id = filter.terms.every((term) => this.adds(term))
        ? JSON.stringify(Object.keys(filter.where).sort())
        : JSON.stringify(filter.where);
      batches.set(id, [...(batches.get(id) ?? []), filter]);
    }
    return [...batches.values()].map((batch) => {
      const names = Object.keys(batch[0].where);
      return {
        filters: batch,
        where: Object.fromEntries(
          names.map((name) => [
            name,
            [...new Set(batch.flatMap((filter) => filter.where[name]))],
          ]),
        ),
        apart: names.filter(
          (name) =>
            new Set(batch.map((filter) => JSON.stringify(filter.where[name])))
              .size > 1,
        ),
      };
    });
  }

  protected id(term: AnalyticsPlannedTerm): string {
    return JSON.stringify([term.measure, term.fold, term.where]);
  }

  /**
   * Both filters at once; `undefined` when no value satisfies both.
   */
  protected intersect(
    left: AnalyticsViewWhere,
    right: AnalyticsViewWhere,
  ): AnalyticsViewWhere | undefined {
    const out: AnalyticsViewWhere = { ...left };
    for (const [key, values] of Object.entries(right)) {
      out[key] = out[key]
        ? values.filter((value) => out[key].includes(value))
        : values;
      if (out[key].length === 0) return undefined;
    }
    return out;
  }

  protected async send(
    reading: Reading,
    query: AdminAnalyticsQuery,
  ): Promise<AnalyticsResult> {
    const id = JSON.stringify(query);
    let sent = reading.sent.get(id);
    if (!sent) {
      sent = this.admin.queryDataset(
        reading.name,
        { ...query, coarsened: false },
        reading.scope,
      );
      reading.sent.set(id, sent);
    }
    const result = await sent;
    if (result.estimated && result.sampleInterval !== 1) {
      reading.estimated = true;
    }
    return result;
  }

  // -------------------------------------------------------------------------
  // Vocabulary

  protected metric(
    view: AnalyticsPlannedView,
    key: string,
  ): AnalyticsPlannedMetric {
    const metric = view.metrics.find((it) => it.key === key);
    if (!metric) {
      throw new BadRequestError(`'${key}' is not a metric of '${view.title}'.`);
    }
    return metric;
  }

  protected assertListed(view: AnalyticsPlannedView, list: ListQuery): void {
    if (!view.dimensions.some((it) => it.key === list.by)) {
      throw new BadRequestError(
        `'${list.by}' is not listed by '${view.title}'.`,
      );
    }
    for (const key of [list.metric, ...(list.metrics ?? [])]) {
      this.metric(view, key);
    }
  }
}
