import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import type { ReportsQuery } from "../../../api/schemas/reportsQuerySchema.ts";
import type { ReportsUrl } from "../../../api/schemas/reportsUrlSchema.ts";
import { prioritySchema } from "../../../mcp/schemas/prioritySchema.ts";
import { reportsValuesAtom } from "../atoms/reportsValuesAtom.ts";

/**
 * A filter of the Reports bar, as a tab declares the ones it honours.
 */
export type ReportsFilterKey =
  | "period"
  | "grain"
  | "compare"
  | "area"
  | "epicId"
  | "releaseId"
  | "tag"
  | "priority"
  | "memberId"
  | "branch"
  | "app"
  | "size"
  | "prompt"
  | "machine"
  | "startedBy"
  | "result"
  | "page"
  | "type";

/**
 * Turns the bar's page query into the query of a report action (#Q2996).
 *
 * Decoded here, one param at a time, because the URL is free text
 * (`reportsUrlSchema`): a value it refuses reads as absent, and a tab only ever
 * sees the filters it declares.
 */
export class ReportsUrlQuery {
  /**
   * The filters whose value the server compares as it is.
   */
  protected readonly freeText = [
    "prompt",
    "machine",
    "startedBy",
    "result",
    "page",
    "type",
    "app",
  ] as const;

  protected readonly alepha = $inject(Alepha);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * The period a report opens on when the URL names none.
   */
  readonly defaultRange = "30d";

  readonly presets = ["7d", "30d", "90d", "6m", "1y", "all"] as const;

  /**
   * Set while the bar's Refresh reloads the page: the report is then asked of
   * the server, not of the browser's cache, which holds an answer a minute.
   */
  protected refreshing = false;

  /**
   * The options of a report's call.
   */
  get options(): { request?: RequestInit } {
    return this.refreshing ? { request: { cache: "no-cache" } } : {};
  }

  /**
   * Run `reload` with every report read past the browser's cache.
   */
  async refresh(reload: () => Promise<unknown>): Promise<void> {
    this.refreshing = true;
    try {
      await reload();
    } finally {
      this.refreshing = false;
    }
  }

  /**
   * Hand the bar the values a report found for its own filters.
   */
  offer(
    values: Partial<
      Record<ReportsFilterKey, Array<{ value: string; label: string }>>
    >,
  ): void {
    this.alepha.store.set(reportsValuesAtom, values);
  }

  /**
   * The query a tab honouring `filters` reads for this URL.
   */
  toQuery(url: ReportsUrl, filters: readonly ReportsFilterKey[]): ReportsQuery {
    const query: ReportsQuery = {};
    const honours = (key: ReportsFilterKey) => filters.includes(key);

    if (honours("period")) {
      Object.assign(query, this.period(url));
    }
    if (honours("grain") && this.isGrain(url.grain)) {
      query.grain = url.grain;
    }
    // On unless switched off, and never over all time, which nothing precedes.
    if (honours("compare") && url.compare !== "false" && query.from) {
      query.compare = true;
    }
    if (honours("area") && url.area) {
      query.area = url.area;
    }
    if (honours("tag") && url.tag) {
      query.tag = url.tag;
    }
    if (honours("epicId") && this.isId(url.epicId)) {
      query.epicId = Number(url.epicId);
    }
    if (honours("releaseId") && this.isId(url.releaseId)) {
      query.releaseId = Number(url.releaseId);
    }
    if (honours("priority")) {
      const priority = prioritySchema.safeParse(url.priority);
      if (priority.success) {
        query.priority = priority.data;
      }
    }
    if (honours("memberId") && url.memberId) {
      query.memberId = url.memberId;
    }
    if (honours("branch") && url.branch) {
      query.branch = url.branch;
    }
    if (honours("size") && /^[1-5]$/.test(url.size ?? "")) {
      query.size = Number(url.size);
    }
    for (const key of this.freeText) {
      if (honours(key) && url[key]) {
        query[key] = url[key];
      }
    }
    return query;
  }

  /**
   * The URL after the bar changed `key`, with what that change invalidates
   * dropped, and an emptied param removed rather than left as `?area=`.
   *
   * Picking a preset forgets a custom range; picking a custom range says so.
   * The comparison is on by default, so only switching it off is written.
   */
  patch(
    url: ReportsUrl,
    key: keyof ReportsUrl | "dates",
    value: string | boolean | string[] | undefined,
  ): Record<string, string> {
    const next: Record<string, string | undefined> = { ...url };
    if (key === "dates") {
      const [from, to] = Array.isArray(value) ? value : [];
      next.range = from && to ? "custom" : undefined;
      next.from = from;
      next.to = to;
    } else if (key === "range") {
      next.range = typeof value === "string" ? value : undefined;
      next.from = undefined;
      next.to = undefined;
    } else if (key === "compare") {
      next.compare = value ? undefined : "false";
    } else {
      next[key] = typeof value === "string" ? value : undefined;
    }
    return Object.fromEntries(
      Object.entries(next).filter(
        (entry): entry is [string, string] => !!entry[1],
      ),
    );
  }

  /**
   * The bounds of the URL's period. A preset has no `to`: it runs up to now.
   *
   * It starts at a day's start, so "7 days" is today and the six before it:
   * seven whole points rather than eight of which two are cut. The address
   * then holds still all day too, which is what lets a browser keep an answer.
   */
  protected period(url: ReportsUrl): Pick<ReportsQuery, "from" | "to"> {
    if (url.range === "custom" && this.isDay(url.from) && this.isDay(url.to)) {
      return {
        from: `${url.from}T00:00:00.000Z`,
        to: `${url.to}T23:59:59.999Z`,
      };
    }
    const range = this.presets.find((it) => it === url.range);
    const preset = range ?? this.defaultRange;
    if (preset === "all") {
      return {};
    }
    const amount = Number.parseInt(preset, 10);
    const unit = preset.endsWith("m")
      ? "month"
      : preset.endsWith("y")
        ? "year"
        : "day";
    const from = this.dt
      .now()
      .subtract(unit === "day" ? amount - 1 : amount, unit)
      .toISOString();
    return { from: `${from.slice(0, 10)}T00:00:00.000Z` };
  }

  protected isGrain(
    value?: string,
  ): value is NonNullable<ReportsQuery["grain"]> {
    return value === "day" || value === "week" || value === "month";
  }

  protected isId(value?: string): boolean {
    return !!value && /^\d+$/.test(value);
  }

  protected isDay(value?: string): boolean {
    return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
  }
}
