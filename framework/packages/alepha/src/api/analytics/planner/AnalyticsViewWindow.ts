import type { AdminAnalyticsQuery } from "../schemas/adminAnalyticsQuerySchema.ts";
import type { AdminAnalyticsRange } from "../schemas/adminAnalyticsViewQuerySchema.ts";
import { AnalyticsBuckets } from "./AnalyticsBuckets.ts";

/**
 * The bounds of a query, in either of its two forms.
 */
export type AnalyticsViewBounds = Pick<
  AdminAnalyticsQuery,
  "since" | "until" | "from" | "to"
>;

/**
 * A period of the analytics page: its buckets, the ones of the period before
 * it, and the bounds of every total read over them. All UTC.
 */
export class AnalyticsViewWindow {
  public static readonly DAYS: Record<
    Exclude<AdminAnalyticsRange, "today">,
    number
  > = { "7d": 7, "30d": 30, "90d": 90 };

  protected static readonly HOUR = 3_600_000;
  protected static readonly DAY = 24 * AnalyticsViewWindow.HOUR;

  public readonly now: number;
  public readonly grain: "hour" | "day";
  public readonly buckets: string[];
  /**
   * The bucket at the same place in the period before, one per bucket.
   */
  public readonly previous: string[];
  /**
   * The bucket still filling.
   */
  public readonly partial: string;
  /**
   * How many buckets are over.
   */
  public readonly complete: number;

  constructor(range: AdminAnalyticsRange, now: number) {
    this.now = now;
    const today = AnalyticsBuckets.startOf(AnalyticsBuckets.bucket(now, "1d"));
    const step =
      range === "today" ? AnalyticsViewWindow.HOUR : AnalyticsViewWindow.DAY;
    const count = range === "today" ? 24 : AnalyticsViewWindow.DAYS[range];
    const start = range === "today" ? today : today - (count - 1) * step;
    const resolution = range === "today" ? "1h" : "1d";
    const keys = (from: number) =>
      Array.from({ length: count }, (_, index) =>
        AnalyticsBuckets.bucket(from + index * step, resolution),
      );
    this.grain = range === "today" ? "hour" : "day";
    this.buckets = keys(start);
    this.previous = keys(start - count * step);
    this.partial = AnalyticsBuckets.bucket(now, resolution);
    this.complete = this.buckets.indexOf(this.partial);
  }

  /**
   * Both periods, whole.
   */
  public get both(): AnalyticsViewBounds {
    return { since: AnalyticsBuckets.day(this.previous[0]) };
  }

  /**
   * The period, up to now.
   */
  public get whole(): AnalyticsViewBounds {
    return { since: AnalyticsBuckets.day(this.buckets[0]) };
  }

  /**
   * The buckets of the period that are over.
   */
  public get done(): AnalyticsViewBounds {
    return this.first(this.buckets);
  }

  /**
   * As many buckets of the period before.
   */
  public get before(): AnalyticsViewBounds {
    return this.first(this.previous);
  }

  protected first(buckets: string[]): AnalyticsViewBounds {
    return {
      from: AnalyticsViewWindow.instant(buckets[0]),
      to: AnalyticsViewWindow.instant(buckets[this.complete]),
    };
  }

  public static instant(bucket: string): string {
    return new Date(AnalyticsBuckets.startOf(bucket)).toISOString();
  }
}
