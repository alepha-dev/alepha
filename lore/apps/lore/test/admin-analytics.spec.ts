import { ProjectAnalytics } from "@lore/core/api";
import { DeployAnalytics } from "@lore/ship/api";
import { Alepha } from "alepha";
import {
  AdminAnalyticsService,
  type AnalyticsView,
} from "alepha/api/analytics";
import { describe, expect, it } from "vitest";

import coreEn from "../../../packages/@lore/core/src/web/locales/en.ts";
import shipEn from "../../../packages/@lore/ship/src/web/locales/en.ts";

/**
 * The admin analytics surface over lore's own datasets. Service-level on
 * purpose: HTTP + `$secure` are covered by the e2e smoke
 * (`apps/e2e/web/admin-analytics.spec.ts`); this asserts the descriptors and the
 * query path against the real `DeployAnalytics` declarations.
 */
describe("Lore admin analytics surface", () => {
  it("lists every sigil dataset with its declared dimensions", async () => {
    const alepha = Alepha.create();
    const analytics = alepha.inject(DeployAnalytics);
    // Core's datasets, since `LoreAnalytics` split per module (#E75), and
    // `host_stats` with them since #E166.
    alepha.inject(ProjectAnalytics);
    const service = alepha.inject(AdminAnalyticsService);
    await alepha.start();

    const names = service
      .listDatasets()
      .map((d) => d.name)
      .sort();
    // A census, so a dataset added without a thought about the admin surface
    // is a red test rather than a silent third row. `sigil_errors` joined on
    // 2026-09-04 (feedback #2085): the error series `sigil_error_groups`
    // structurally cannot hold, since that table keeps a running all-time
    // total per fingerprint and never the occurrences. `host_stats` joined on
    // 2026-09-05 (epic #20, quest #1627) and left with the Go Bay's hosts
    // (#E207). `project_activity` joined on 2026-09-20 (epic #E65): the rate
    // half of the audit log, keyed by project and read by Home's momentum
    // bars, and no sigil page reads it. `mcp_calls` joined on 2026-09-20 too
    // (#E65 again): what the MCP
    // surface is asked for, keyed by tool, and the first dataset here whose
    // events exist nowhere else in the app at all - a tool READ leaves no
    // row in any entity table. `sigil_pageviews` joined on 2026-11-28
    // (#E179): the page view log, the first event log here.
    // `machine_gauges` joined on 2026-12-16 (#Q5310): a machine's gauges
    // over time, what `host_stats` was for the Go Bay's hosts.
    expect(names).toEqual([
      "machine_gauges",
      "mcp_calls",
      "project_activity",
      "sigil_errors",
      "sigil_pageviews",
      "sigil_requests",
      "sigil_views",
      "sigil_vitals",
      "uptime_probes",
    ]);

    const views = service.listDatasets().find((d) => d.name === "sigil_views");
    const dimensions = Object.keys(views?.dimensions.properties ?? {}).sort();
    expect(dimensions).toEqual(
      [
        "campaign",
        "country",
        "device",
        "path",
        "referrer",
        "sigilId",
        "traffic",
        "browser",
        "os",
        "auth",
      ].sort(),
    );
    expect(Object.keys(views?.measures.properties ?? {}).sort()).toEqual(
      ["count", "engaged", "entries"].sort(),
    );

    // The wire format, pinned. This used to assert `dimensions.at(-1) ===
    // "traffic"`, because slots derived from the sorted list and a dimension
    // added anywhere but the end shifted every slot after it, so the name
    // had to be chosen for where it sorted. `slots` replaced that constraint
    // with a declaration, and this assertion moved with it.
    //
    // The list is the positions production has already written. It is a
    // PREFIX check on purpose: appending a new dimension must not fail this
    // test (that is the whole point of append-only), while inserting,
    // reordering or dropping one must.
    const pinned = analytics.views.dataset.slots.dimensions;
    expect(pinned.slice(0, 7)).toEqual([
      "campaign",
      "country",
      "device",
      "path",
      "referrer",
      "sigilId",
      "traffic",
    ]);
    // The three that prove the pin does its job. `browser` sorts BEFORE
    // `campaign` and `os` between `device` and `path`, so under the old
    // alphabetical derivation adding them would have moved every slot above
    // and hidden another month of production data.
    //
    // ⚠️ `auth` is the strongest case yet: it sorts FIRST of all nine, so
    // alphabetical derivation would have pushed EVERY slot on this dataset
    // along - not a suffix of them - and made every row production holds
    // unreadable in one deploy. Appended, it sits at 9 and nothing moved,
    // which is what the prefix assertion above actually checks.
    expect(pinned.slice(7)).toEqual(["browser", "os", "auth"]);
    expect(analytics.views.dataset.slots.measures.slice(0, 3)).toEqual([
      "count",
      "engaged",
      "entries",
    ]);
    expect(analytics.vitals.dataset.slots.dimensions.slice(0, 4)).toEqual([
      "bucket",
      "metric",
      "path",
      "sigilId",
    ]);
  });

  it("answers a recorded view through the admin query path", async () => {
    const alepha = Alepha.create();
    const analytics = alepha.inject(DeployAnalytics);
    const service = alepha.inject(AdminAnalyticsService);
    await alepha.start();

    await analytics.views.record({
      sigilId: "s1",
      path: "/docs",
      country: "FR",
      count: 3,
      hour: "2026-08-09T10",
    });

    const result = await service.queryDataset("sigil_views", {
      since: "2026-08-09",
      groupBy: ["path"],
      select: { count: "sum" },
    });
    expect(result.rows).toEqual([{ path: "/docs", count: 3 }]);
    expect(result.estimated).toBe(false);
  });

  it("describes every dataset, and names each word of it in the catalogues", async () => {
    const alepha = Alepha.create();
    const core = alepha.inject(ProjectAnalytics);
    const ship = alepha.inject(DeployAnalytics);
    const service = alepha.inject(AdminAnalyticsService);
    await alepha.start();

    // In the order of the page: a tab and a card each, the raw `sigil_views`
    // left to `sigil_pageviews`.
    const shown = service
      .listDatasets()
      .flatMap((it) => (it.view ? [it.view] : []))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    expect(shown.map((view) => view.title)).toEqual([
      "Activity",
      "Agent calls",
      "Visitors",
      "Uptime",
      "Errors",
      "Requests",
      "Page speed",
      "Machines",
    ]);

    // The page reads a view's words from the catalogue, where French is, and
    // falls back on the view. English in both, so it has to be the same.
    const words = (datasets: Array<{ name: string; view?: unknown }>) =>
      Object.fromEntries(
        datasets.flatMap(({ name, view }) => {
          const declared = view as AnalyticsView | false | undefined;
          if (!declared) return [];
          const own: Array<[string, string | undefined]> = [
            ["title", declared.title],
            ["unit", declared.unit],
            ...Object.entries(declared.metrics).map(
              ([key, metric]): [string, string] => [
                `metrics.${key}`,
                metric.label,
              ],
            ),
            ...Object.entries(declared.dimensions).flatMap(
              ([key, dimension]): Array<[string, string]> => [
                [`dimensions.${key}`, dimension.label],
                ...Object.entries(dimension.values ?? {}).map(
                  ([value, label]): [string, string] => [
                    `values.${key}.${value}`,
                    label,
                  ],
                ),
              ],
            ),
            ["alert", declared.alert?.label],
            ["alertOk", declared.alert?.ok],
          ];
          return own.flatMap(([key, label]) =>
            label === undefined ? [] : [[`analytics.${name}.${key}`, label]],
          );
        }),
      );
    const catalogue = (entries: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(entries).filter(([key]) => key.startsWith("analytics.")),
      );
    expect(catalogue(coreEn)).toEqual(
      words([
        core.activity.dataset,
        core.mcpCalls.dataset,
        core.machineGauges.dataset,
      ]),
    );
    expect(catalogue(shipEn)).toEqual(
      words([
        ship.pageviews.eventLog,
        ship.probes.dataset,
        ship.errors.dataset,
        ship.requests.dataset,
        ship.vitals.dataset,
      ]),
    );
  });
});
