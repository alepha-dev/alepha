import { DashboardMetricCatalog } from "@lore/core/schemas";
import { WorkDashboardMetrics } from "@lore/plan/schemas";
import { DeployDashboardMetrics } from "@lore/ship/schemas";
import { Alepha } from "alepha";
import { AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { afterEach, beforeEach, describe, it } from "vitest";

import { type LoreRouter, bootLore } from "./fixtures/bootLore.ts";

/**
 * Every drill-through in the metric catalogue lands on a route that exists.
 *
 * `DashboardMetricCatalog.link()` names routes as plain strings, because the
 * catalogue has to stay importable by the browser AND resolvable on the
 * server, and `AppRouter` is a browser module. Plain strings are exactly the
 * shape `apps/lore/AGENTS.md` warns about: `router.path(name)` widens an
 * unknown name to the `string` overload, so a `$page` rename keeps the build
 * green and throws the first time a reader clicks the tile.
 *
 * This is the guard. Same job as `app-routes.spec.ts`, for the one place
 * route names live outside `src/web`.
 */
describe("dashboard drill-through links", () => {
  let alepha: Alepha;
  let router: ReactRouter<LoreRouter>;
  let catalog: DashboardMetricCatalog;

  beforeEach(async () => {
    alepha = Alepha.create({ env: { LOG_LEVEL: "error", SERVER_PORT: 0 } });
    // The descriptors are registered by each module (#Q2623), from the
    // declarative half both runtimes load.
    alepha.inject(WorkDashboardMetrics);
    alepha.inject(DeployDashboardMetrics);
    alepha.with(AlephaReactRouter);
    bootLore(alepha, ["routes"]);
    catalog = alepha.inject(DashboardMetricCatalog);
    router = alepha.inject(ReactRouter);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  /**
   * Every param any catalogue link can ask for, so `path()` can build one.
   *
   * ⚠️ `epicNumber` is the epic's PER-PROJECT number, not its row id, and it
   * reaches `link()` through `DashboardCardTarget` because the stored scope
   * carries the id and `/epics/:epicNumber` takes the other one.
   */
  const params = {
    projectSlug: "demo",
    app: "docs",
    env: "production",
    epicNumber: "46",
    releaseTag: "0.28.0",
    tag: "needs-answer",
  };

  it("resolves every metric's link to a real path", ({ expect }) => {
    // A guard that silently checks nothing is worse than no guard.
    expect(catalog.all().length).toBeGreaterThan(0);

    for (const metric of catalog.all()) {
      const link = metric.link(
        { kind: "all" },
        {
          projectSlug: params.projectSlug,
          app: params.app,
          env: params.env,
          epicNumber: Number(params.epicNumber),
          releaseTag: params.releaseTag,
          tag: params.tag,
        },
      );
      // A note written on the board is the destination itself (#Q2659), and
      // so is a Bot card (#Q5928).
      if (metric.key === "note" || metric.key === "card") {
        expect(link).toBeUndefined();
        continue;
      }
      expect(link, `metric '${metric.key}' produced no link`).toBeDefined();
      expect(
        router.path(link!.route, { params, query: link!.query }),
        `metric '${metric.key}' names a route that does not resolve`,
      ).toMatch(/^\/demo/);
    }
  });

  it("sends the active-quests tile to status=todo, not to its own filter", ({
    expect,
  }) => {
    // The count is `new + accepted`; the link is `todo` only, because the
    // questlog rail already shows the accepted ones. This divergence is the
    // reason `link()` is a declared function rather than a translation of the
    // filter — if someone "fixes" it, this fails.
    const link = catalog
      .get("activeQuests")
      .link({ kind: "all" }, { projectSlug: "demo" });

    expect(link).toEqual({
      route: "projectQuests",
      params: { projectSlug: "demo" },
      query: { status: "todo" },
    });
    // `/quests`, not `/`: the quest list moved off the project root when
    // Activity took it. The tile still names its destination by ROUTE, which
    // is why the move needed no change to the catalog — only to this
    // assertion, which is the one place the path is spelled out.
    expect(router.path(link!.route, { params, query: link!.query })).toBe(
      "/demo/quests?status=todo",
    );
  });

  it("addresses an epic by its number and never by its row id", ({
    expect,
  }) => {
    // The trap #Q2140 exists for: the scope stores `epicId`, the route takes
    // `epicNumber`, and both are integers. A card that shipped the id would
    // land on a real page showing somebody else's epic, silently.
    const link = catalog
      .get("epicProgress")
      .link(
        { kind: "epic", epicId: 981 },
        { projectSlug: "demo", epicNumber: 46 },
      );

    expect(link).toEqual({
      route: "projectEpic",
      params: { projectSlug: "demo", epicNumber: "46" },
    });
    expect(router.path(link!.route, { params: link!.params })).toBe(
      "/demo/epics/46",
    );
  });

  it("addresses a release by its tag, never by its row id", ({ expect }) => {
    const link = catalog
      .get("releaseProgress")
      .link(
        { kind: "release", releaseId: 12 },
        { projectSlug: "demo", releaseTag: "0.28.0" },
      );

    expect(link).toEqual({
      route: "projectRelease",
      params: { projectSlug: "demo", releaseTag: "0.28.0" },
    });
    expect(router.path(link!.route, { params: link!.params })).toBe(
      "/demo/releases/0.28.0",
    );
  });

  it("opens the tag card on the OPEN half of its own tag", ({ expect }) => {
    const link = catalog
      .get("tagCompletion")
      .link(
        { kind: "projects", projectIds: [1] },
        { projectSlug: "demo", tag: "needs-answer" },
      );

    // ⚠️ Deliberately disagrees with the count, like the active-quests tile:
    // the number is a completion ratio, so the useful thing to open is what
    // is LEFT rather than what is finished.
    expect(link).toEqual({
      route: "projectQuests",
      params: { projectSlug: "demo" },
      query: { tag: "needs-answer", status: "todo,in_progress" },
    });
    expect(router.path(link!.route, { params, query: link!.query })).toBe(
      "/demo/quests?tag=needs-answer&status=todo%2Cin_progress",
    );
  });

  it("opens analytics for the exact app environment", ({ expect }) => {
    const link = catalog
      .get("uniqueVisitors")
      .link(
        { kind: "apps", sigilIds: ["sigil"] },
        { projectSlug: "alepha", app: "docs", env: "production" },
      );

    expect(link).toEqual({
      route: "appAnalytics",
      params: {
        projectSlug: "alepha",
        app: "docs",
        env: "production",
      },
    });
    expect(router.path(link!.route, { params: link!.params })).toBe(
      "/alepha/apps/docs/production/analytics",
    );
  });

  it("gives no link at all when the target does not exist", ({ expect }) => {
    // Better no link than a 404. The visitors tile needs both halves of an
    // app instance, and a missing environment cannot name a destination.
    expect(
      catalog
        .get("uniqueVisitors")
        .link({ kind: "all" }, { projectSlug: "demo", app: "docs" }),
    ).toBeUndefined();
    expect(
      catalog.get("activeQuests").link({ kind: "all" }, {}),
    ).toBeUndefined();
    // An epic card with no number resolved is the same rule: better no link
    // than one built with `undefined` in the path.
    expect(
      catalog
        .get("epicProgress")
        .link({ kind: "epic", epicId: 1 }, { projectSlug: "demo" }),
    ).toBeUndefined();
    // `releases.tag` is optional at the column, so this is a real state and
    // not a defensive branch: better no link than `/releases/undefined`.
    expect(
      catalog
        .get("releaseProgress")
        .link({ kind: "release", releaseId: 1 }, { projectSlug: "demo" }),
    ).toBeUndefined();
  });
});
