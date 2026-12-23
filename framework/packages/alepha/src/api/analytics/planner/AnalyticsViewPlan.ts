import { AlephaError } from "alepha";

import type { AdminFold } from "../schemas/adminFoldSchema.ts";
import type { AnalyticsDataset } from "../schemas/analyticsDatasetSchema.ts";
import type { AnalyticsFilter } from "../schemas/analyticsQuerySchema.ts";
import type {
  AnalyticsView,
  AnalyticsViewAlert,
  AnalyticsViewDimension,
  AnalyticsViewFormat,
  AnalyticsViewMetric,
  AnalyticsViewRank,
  AnalyticsViewTerm,
} from "../schemas/analyticsViewSchema.ts";
import type { AnalyticsEventLog } from "../schemas/eventLogSchema.ts";
import { AnalyticsFolds } from "./AnalyticsFolds.ts";
import { EventLogPlan } from "./EventLogPlan.ts";

/**
 * A filter with every value as a list, so two of them intersect.
 */
export type AnalyticsViewWhere = Record<string, Array<string | number>>;

export interface AnalyticsPlannedTerm {
  measure: string;
  fold: AdminFold;
  where: AnalyticsViewWhere;
}

export interface AnalyticsPlannedMetric {
  key: string;
  label: string;
  value: AnalyticsPlannedTerm;
  per?: AnalyticsPlannedTerm;
  format: AnalyticsViewFormat;
  rank: AnalyticsViewRank;
  scale: number;
}

export interface AnalyticsPlannedDimension extends AnalyticsViewDimension {
  key: string;
}

/**
 * A view with every default filled in and every name checked.
 */
export interface AnalyticsPlannedView {
  title: string;
  unit?: string;
  order?: number;
  continuous: boolean;
  metrics: AnalyticsPlannedMetric[];
  dimensions: AnalyticsPlannedDimension[];
  top?: string;
  alert?: AnalyticsViewAlert;
  /**
   * The cheapest term that is present wherever a row is.
   */
  rows: AnalyticsPlannedTerm;
}

/**
 * The names a view may use: what the dataset declares.
 */
export interface AnalyticsViewVocabulary {
  name: string;
  dimensions: string[];
  /**
   * The folds of each measure, the default one first.
   */
  folds: Record<string, AdminFold[]>;
}

/**
 * Turns a `view`, or its absence, into what the admin analytics page reads.
 *
 * Pure and static, like `AnalyticsFolds`: the primitives call it at boot to
 * refuse a view naming something the dataset does not declare, and the admin
 * services call it again to answer.
 */
export class AnalyticsViewPlan {
  /**
   * A metric key is part of a URL and of a translation key.
   */
  public static readonly KEY = /^[A-Za-z][A-Za-z0-9_]*$/;

  public static forDataset(
    dataset: AnalyticsDataset,
  ): AnalyticsPlannedView | undefined {
    const vocabulary = AnalyticsViewPlan.datasetVocabulary(dataset);
    return AnalyticsViewPlan.plan(vocabulary, dataset.view, vocabulary.folds);
  }

  /**
   * An event log's default metrics keep the first fold of each column only: a
   * numeric column folds four ways, and nobody reads the smallest `views`.
   */
  public static forEventLog(
    log: AnalyticsEventLog,
  ): AnalyticsPlannedView | undefined {
    const vocabulary = {
      name: log.name,
      dimensions: Object.keys(log.schema.shape),
      folds: EventLogPlan.folds(log),
    };
    const first = Object.fromEntries(
      Object.entries(vocabulary.folds).map(([key, folds]) => [
        key,
        folds.slice(0, 1),
      ]),
    );
    return AnalyticsViewPlan.plan(vocabulary, log.view, first);
  }

  protected static datasetVocabulary(
    dataset: AnalyticsDataset,
  ): AnalyticsViewVocabulary {
    return {
      name: dataset.name,
      dimensions: Object.keys(dataset.dimensions.shape),
      folds: Object.fromEntries(
        Object.keys(dataset.measures.shape).map((measure) => {
          const folds = AnalyticsFolds.of(dataset, measure);
          return [
            measure,
            folds.includes("sum")
              ? ["sum", ...folds.filter((fold) => fold !== "sum")]
              : folds,
          ] as [string, AdminFold[]];
        }),
      ),
    };
  }

  protected static plan(
    vocabulary: AnalyticsViewVocabulary,
    view: AnalyticsView | false | undefined,
    defaults: Record<string, AdminFold[]>,
  ): AnalyticsPlannedView | undefined {
    if (view === false) return undefined;
    return view
      ? AnalyticsViewPlan.declared(vocabulary, view)
      : AnalyticsViewPlan.derived(vocabulary, defaults);
  }

  /**
   * The view of a dataset that declares none.
   */
  protected static derived(
    vocabulary: AnalyticsViewVocabulary,
    folds: Record<string, AdminFold[]>,
  ): AnalyticsPlannedView {
    const metrics = Object.entries(folds).flatMap(([measure, list]) =>
      list.map((fold): AnalyticsPlannedMetric => {
        const plain = fold === "sum" || fold === "count";
        const label = AnalyticsViewPlan.humanise(measure);
        return {
          key: plain ? measure : `${measure}_${fold}`,
          label: plain ? label : `${label} (${fold})`,
          value: { measure, fold, where: {} },
          format: "number",
          rank: "volume",
          scale: 1,
        };
      }),
    );
    return {
      title: AnalyticsViewPlan.humanise(vocabulary.name),
      continuous: false,
      metrics,
      dimensions: vocabulary.dimensions.map((key) => ({
        key,
        label: AnalyticsViewPlan.humanise(key),
      })),
      top: vocabulary.dimensions[0],
      rows: AnalyticsViewPlan.rows(vocabulary),
    };
  }

  protected static declared(
    vocabulary: AnalyticsViewVocabulary,
    view: AnalyticsView,
  ): AnalyticsPlannedView {
    const refuse = (reason: string): never => {
      throw new AlephaError(`The view of '${vocabulary.name}' ${reason}`);
    };
    const metrics = Object.entries(view.metrics).map(([key, metric]) => {
      if (!AnalyticsViewPlan.KEY.test(key)) {
        refuse(
          `names a metric '${key}'; a metric key is letters, digits and underscores, starting with a letter.`,
        );
      }
      return AnalyticsViewPlan.metric(vocabulary, key, metric, refuse);
    });
    if (metrics.length === 0) refuse("declares no metric.");

    const dimensions = Object.entries(view.dimensions).map(
      ([key, dimension]) => {
        if (!vocabulary.dimensions.includes(key)) {
          refuse(
            `names '${key}', which is not one of its dimensions: ${vocabulary.dimensions.join(", ")}.`,
          );
        }
        return { ...dimension, key };
      },
    );
    const shown = (key: string) => dimensions.some((it) => it.key === key);
    if (view.top !== undefined && !shown(view.top)) {
      refuse(`takes its top from '${view.top}', which it does not list.`);
    }
    const alert = view.alert;
    if (alert) {
      if (!metrics.some((it) => it.key === alert.metric)) {
        refuse(`alerts on '${alert.metric}', which is not one of its metrics.`);
      }
      if (alert.by !== undefined && !shown(alert.by)) {
        refuse(`alerts by '${alert.by}', which it does not list.`);
      }
      if (alert.below === undefined && alert.above === undefined) {
        refuse("declares an alert with neither 'below' nor 'above'.");
      }
    }
    return {
      title: view.title,
      unit: view.unit,
      order: view.order,
      continuous: view.continuous ?? false,
      metrics,
      dimensions,
      top: view.top ?? dimensions[0]?.key,
      alert,
      rows: AnalyticsViewPlan.rows(vocabulary),
    };
  }

  protected static rows(
    vocabulary: AnalyticsViewVocabulary,
  ): AnalyticsPlannedTerm {
    const [measure, folds] = Object.entries(vocabulary.folds)[0];
    return { measure, fold: folds[0], where: {} };
  }

  protected static metric(
    vocabulary: AnalyticsViewVocabulary,
    key: string,
    metric: AnalyticsViewMetric,
    refuse: (reason: string) => never,
  ): AnalyticsPlannedMetric {
    const term = (raw: string | AnalyticsViewTerm): AnalyticsPlannedTerm => {
      const { measure, fold, where } =
        typeof raw === "string"
          ? { measure: raw, fold: undefined, where: undefined }
          : raw;
      const folds = Object.hasOwn(vocabulary.folds, measure)
        ? vocabulary.folds[measure]
        : refuse(
            `reads '${measure}' in '${key}', which is not one of its measures: ${Object.keys(vocabulary.folds).join(", ")}.`,
          );
      if (fold !== undefined && !folds.includes(fold)) {
        refuse(
          `asks for '${fold}' of '${measure}' in '${key}', which declares ${folds.join(", ")} only.`,
        );
      }
      for (const name of Object.keys(where ?? {})) {
        if (!vocabulary.dimensions.includes(name)) {
          refuse(
            `filters '${key}' on '${name}', which is not one of its dimensions: ${vocabulary.dimensions.join(", ")}.`,
          );
        }
      }
      return {
        measure,
        fold: fold ?? folds[0],
        where: AnalyticsViewPlan.lists(where),
      };
    };
    return {
      key,
      label: metric.label,
      value: term(metric.value),
      per: metric.per === undefined ? undefined : term(metric.per),
      format: metric.format ?? "number",
      rank: metric.rank ?? "volume",
      scale: metric.scale ?? 1,
    };
  }

  /**
   * The view a scoped surface publishes: a pinned dimension is left out, with
   * every metric that filters on it and the alert that depends on either.
   * `undefined` when no metric is left.
   */
  public static withoutPinned(
    view: AnalyticsPlannedView,
    pinned: string[],
  ): AnalyticsPlannedView | undefined {
    if (pinned.length === 0) return view;
    const free = (term?: AnalyticsPlannedTerm) =>
      !term || !Object.keys(term.where).some((key) => pinned.includes(key));
    const metrics = view.metrics.filter(
      (metric) => free(metric.value) && free(metric.per),
    );
    if (metrics.length === 0) return undefined;
    const dimensions = view.dimensions.filter(
      (dimension) => !pinned.includes(dimension.key),
    );
    const alert = view.alert;
    return {
      ...view,
      metrics,
      dimensions,
      top: dimensions.some((it) => it.key === view.top)
        ? view.top
        : dimensions[0]?.key,
      alert:
        alert &&
        metrics.some((it) => it.key === alert.metric) &&
        !(alert.by !== undefined && pinned.includes(alert.by))
          ? alert
          : undefined,
    };
  }

  public static lists(where: AnalyticsFilter | undefined): AnalyticsViewWhere {
    return Object.fromEntries(
      Object.entries(where ?? {}).map(([key, value]) => [
        key,
        typeof value === "object" ? value.inArray : [value],
      ]),
    );
  }

  /**
   * `page_views` and `pageViews` both read "Page views".
   */
  public static humanise(name: string): string {
    const words = name
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/_+/g, " ")
      .trim()
      .toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
}
