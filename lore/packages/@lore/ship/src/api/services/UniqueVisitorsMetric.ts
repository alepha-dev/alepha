import {
  DashboardMetricRegistry,
  type DashboardMetricResolver,
  type DashboardResolvable,
} from "@lore/core/api";
import {
  type DashboardCardValue,
  DashboardMetricCatalog,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { appInstances } from "../entities/appInstances.ts";
import { DeployAnalytics } from "../entities/deployAnalytics.ts";
import { type Sigil, sigils } from "../entities/sigils.ts";
import { DailyVisitorsService } from "./DailyVisitorsService.ts";

/**
 * The average day's human audience over the board's window, against the
 * window of the same length before it (#Q4215; yesterday against the day
 * before until then).
 *
 * ## Visitors, never views
 *
 * Views are best-effort and inflatable by anyone holding a sigil token,
 * while a distinct visitor is one hash however many views it reports. A
 * delta amplifies whatever noise is in both of its windows, so it belongs on
 * the number that cannot be inflated.
 *
 * ## No `estimated` flag, and that is not an omission
 *
 * `insightsResourceSchema` carries `estimated` / `sampleInterval` so a UI
 * never renders a sampled number in the typography of a measured one. This
 * tile sets neither, because a distinct visitor count cannot be sampled: it
 * comes from the page view log (`DeployAnalytics.pageviews`), an event log
 * that keeps every row and is never sampled. A views tile would have to
 * carry the flags; this one has nothing to disclose.
 *
 * ## Beacon or nothing
 *
 * An app whose `kinds` lacks `beacon` reports no page views at all, and its
 * analytics route 404s (`assertBeacon` in `DeployRouter`). So beacon-less apps
 * are filtered out of the measurement AND out of the link: a card that
 * counted a silent app would report a permanent zero, and a link that
 * targeted one would be a link to an error page. With no beacon app in
 * scope the card says so through `detail.noBeaconApp` rather than rendering
 * a zero that looks like a traffic collapse.
 */
export class UniqueVisitorsMetric implements DashboardMetricResolver {
  protected readonly dashboard = $inject(DashboardMetricRegistry);

  constructor() {
    // Registered by the module that owns the metric (#E75, #Q2623).
    this.dashboard.register(this);
  }

  readonly metric = "uniqueVisitors";

  protected readonly sigils = $repository(sigils);
  protected readonly instances = $repository(appInstances);
  protected readonly visitors = $inject(DailyVisitorsService);
  protected readonly datasets = $inject(DeployAnalytics);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly catalog = $inject(DashboardMetricCatalog);

  async resolveAll(
    cards: DashboardResolvable[],
  ): Promise<
    Map<number, Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">>
  > {
    const out = new Map<
      number,
      Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">
    >();

    for (const entry of cards) {
      out.set(entry.card.id, await this.resolveOne(entry));
    }

    return out;
  }

  protected async resolveOne(
    entry: DashboardResolvable,
  ): Promise<Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">> {
    const apps = await this.scopedApps(entry);
    const beacons = apps.filter((sigil) => sigil.kinds?.includes("beacon"));

    if (beacons.length === 0) {
      // Deliberately not `value: 0`. "No app is reporting" and "nobody
      // visited" are different facts and only one of them is about traffic.
      // `empty` is the data gate (#Q2649): no app at all, or none with the
      // beacon kind, and the tile says so rather than showing a zero.
      return {
        empty: apps.length === 0 ? "noSigil" : "noBeacon",
        detail: { noBeaconApp: true },
      };
    }

    const ids = beacons.map((it) => it.id);
    // The board's window, in complete UTC days ending yesterday, and the
    // window of the same length before it for the delta (#Q4215).
    const until = this.visitors.lastCompleteDay();
    const length = Math.max(1, entry.windowDays);
    const days = this.daysBack(until, length);
    const previousDays = this.daysBack(this.shift(days[0]!, -1), length);
    // Humans only: a crawler is not an audience. `humans` means "did not
    // declare itself a bot and came from no listed hosting network", the same
    // population as the Insights page's
    // default (`trafficFilterSchema`).
    // Distinct sessions per day from the page view log: each day exact. The
    // window and the one before reach 60 days back at most, inside the
    // log's 90. A declared bot has no row there, so this is people.
    const read = await this.datasets.pageviews.query({
      since: previousDays[0]!,
      until,
      where: { sigilId: { inArray: ids }, traffic: "human" },
      groupBy: ["day"],
      select: { visitors: { distinct: "sessionId" } },
    });
    const byDay = new Map(
      read.rows.map((row) => [String(row.day), Number(row.visitors ?? 0)]),
    );
    const sum = (list: string[]) =>
      list.reduce((total, day) => total + (byDay.get(day) ?? 0), 0);
    const current = sum(days);
    const previous = sum(previousDays);
    // The apps slot's data gate (#Q2657): an app heard from in 30 days.
    const since = this.dateTime.now().subtract(30, "day").toISOString();
    const heard = apps.some(
      (app) => !!app.lastSeenAt && app.lastSeenAt >= since,
    );
    const project = entry.scope.projects.find(
      (it) => it.id === beacons[0]!.projectId,
    );
    const instance = await this.instances.findOne({
      where: {
        projectId: { eq: beacons[0]!.projectId },
        sigilId: { eq: beacons[0]!.id },
      },
    });

    return {
      // The average day's visitors, not a sum: the tile means a day's
      // audience (#Q4215), and a sum of daily counts would read as a
      // distinct count of the window. Both windows have the same length, so
      // the delta of the sums is the delta of the averages.
      value: Math.round(current / length),
      delta: this.visitors.percentChange(previous, current),
      // The sparkline (#Q2657): one point per day of the window, zero-filled.
      series: days.map((at) => ({ at, value: byDay.get(at) ?? 0 })),
      detail: {
        since: days[0],
        until,
        days: length,
        previous: Math.round(previous / length),
        heard,
      },
      // A single app has one destination. With several, the link targets the
      // first beacon app in scope rather than nothing: there is no
      // cross-app analytics page, and "somewhere real" beats "not clickable".
      link: this.catalog.get(this.metric).link(entry.card.scope, {
        projectSlug: project?.slug,
        app: instance?.app,
        env: instance?.env,
      }),
    };
  }

  /**
   * `length` consecutive UTC days ending on `last`, oldest first.
   */
  protected daysBack(last: string, length: number): string[] {
    return Array.from({ length }, (_, index) =>
      this.shift(last, index - (length - 1)),
    );
  }

  /**
   * `YYYY-MM-DD` shifted by whole days, UTC.
   */
  protected shift(day: string, days: number): string {
    return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000)
      .toISOString()
      .slice(0, 10);
  }

  /**
   * The apps this card measures.
   *
   * An `apps` scope names them and they are already loaded. A `projects`
   * scope means every app enrolled in those projects, which is a read — the
   * scope service does not fetch them, because most metrics have no use for
   * them.
   */
  protected async scopedApps(entry: DashboardResolvable): Promise<Sigil[]> {
    if (entry.scope.sigilIds) {
      return entry.scope.subjects
        .filter((it) => it.kind === "app")
        .map((it) => it.row as Sigil);
    }
    if (entry.scope.projectIds.length === 0) {
      return [];
    }
    return this.sigils.findMany({
      where: { projectId: { inArray: entry.scope.projectIds } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
    });
  }
}
