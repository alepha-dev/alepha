import { ProjectSlugService } from "@lore/core/schemas";
import { insightsDimensionResourceSchema } from "@lore/ship/schemas";
import { ANALYTICS_DIMENSIONS } from "@lore/ship/web";
import { Alepha } from "alepha";
import { $page } from "alepha/react/router";
import {
  AlephaReactRouter,
  ReactPageProvider,
  ReactRouter,
  Redirection,
} from "alepha/react/router";
import { afterEach, beforeEach, describe, it } from "vitest";

import { type LoreRouter, bootLore } from "./fixtures/bootLore.ts";

/**
 * The route table, pinned by name.
 *
 * `router.path(name)` takes `keyof VirtualRouter<T> | string`, so a name that no
 * longer exists is not a type error anywhere — it widens to the plain `string`
 * overload, the build stays green, and `pathname()` throws the first time a user
 * reaches the call site. That has cost this app a production page more than
 * once: the settings nav array below is the one `AppRouter.ts`
 * documents as having taken every settings page down when a route it named was
 * renamed without it.
 *
 * ⚠️ This covers the names the app hands the router **as plain strings** — every
 * `router.path(…)` / `router.push(…)` call and every `route: "…"` nav array in
 * `src/`. It is not a census of the route table: a `$page` nobody navigates to
 * by name is not here, and does not need to be. Regenerate the list with
 *
 *   grep -rhoE 'router\.(path|push|replace|isActive)\(\s*"[a-zA-Z]+"' src/
 *   grep -rn 'route: "' src/
 *
 * and add anything new. A name that appears in a nav array but not here is a
 * route with no guard at all.
 */
const NAV_ROUTE_NAMES = [
  // The instance's legal pages (#Q5022): the footers and the sign-up line,
  // legal/publishedLegalLinks.ts and LegalConsent.tsx.
  "legalNotice",
  "legalPrivacy",
  "legalTerms",
  // Sidebar + breadcrumbs — ProjectView.tsx
  "project",
  "projectQuests",
  "projectEpics",
  "projectEpic",
  "projectErrors",
  // One error's own page, opened from the inbox, an app's Errors tab and
  // the error page's own previous, next and linked error (#E185).
  "projectError",
  "projectFeedback",
  "projectReleases",
  // Opening a release from the list — ProjectReleases.tsx
  "projectRelease",
  "projectFolios",
  "projectReports",
  "projectSettingsBanner",
  "projectSettingsMachines",
  // Settings > Machines > Accounts: its tab, and the run dialog's link
  // when a project has none (#Q4637, #Q4935).
  "projectSettingsAccounts",
  // Build's band and the code browser (#Q4133, #Q5379): capabilityNav.ts,
  // BuildShell.ts, codeRepoTabs.ts.
  "projectCode",
  "codeRepoHome",
  // Reports' Quality tab (#Q4217): QualityShell.ts.
  "reportsQuality",
  // Reports' Build tab (#Q6818): BuildReportShell.ts.
  "reportsBuild",
  // Apps section + the per-app tab bar — capabilityNav.ts, AppLayout.tsx,
  // AppSettings.tsx
  "projectApps",
  "projectUptime",
  "projectMonitor",
  "app",
  "appAnalytics",
  "appAnalyticsDimension",
  "appVitals",
  "projectArtifact",
  "appSettings",
  // A stack environment's tab bar and its crumb — stackTabs.ts,
  // DeployShell.ts, and the bare URL's redirect in DeployRouter.ts (#Q4808)
  "projectStackEnvironment",
  "stackServices",
  "stackDeploys",
  "stackRevisions",
  "stackRoutes",
  "stackVariables",
  "stackVolumes",
  "stackBackups",
  "stackSettings",
  // Settings sections and tabs — projectSettingsSections.ts, read by the
  // sidebar group and the tab bar. The heir of the nav array that broke.
  "projectSettingsCapabilities",
  "projectSettingsMembers",
  "projectSettingsRanks",
  "projectSettingsAreas",
  "projectSettingsArea",
  "projectSettingsWork",
  "projectSettingsBoard",
  "projectSettingsTagColors",
  "projectSettingsFeedback",
  "projectSettingsEntries",
  "projectSettingsRequirements",
  "projectSettingsQuality",
  "projectSettingsPrompts",
  "projectSettingsBots",
  // A machine's console (#Q5091): MachineLayout.tsx's tabs, and the host
  // tiles' row links (`HostsMetric`, `HostStatsMetric`, ...).
  "machine",
  "machineOverview",
  "machineApps",
  "machineIngress",
  "machineMetrics",
  "machineRunners",
  "machineCommands",
  "machineSettings",
  // Reports tab bar — ReportsLayout.tsx
  "reportsQuests",
  "reportsMembers",
  "reportsQuality",
  "reportsBuild",
  // Folios — FolioBrowser / the folio workspace
  "projectFoliosNew",
  "projectFoliosFolio",
  // Quests
  "projectQuest",
  "projectQuestGraph",
  // Outside a project
  "home",
  "login",
  "register",
  "projectCreate",
  "projectFeedbackRequest",
];

// Boots the router rather than reading source by path. Once a package's pages
// declare `parent:` (`$pageProject`, #Q2609), this spec registers that
// package's web module beside `AppRouter`, or its names fall out of the table.
describe("the route table", () => {
  let alepha: Alepha;
  let router: ReactRouter<LoreRouter>;
  let slugs: ProjectSlugService;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0 },
    });
    alepha.with(AlephaReactRouter);
    // Every `@lore` web module, as both entries register them: a package's
    // pages join the project layout by `parent:` (`$pageProject`), so a
    // module left out here drops its names from the table.
    bootLore(alepha, ["web"]);
    // Every router, and the account sections, which declare no route.
    bootLore(alepha, ["routes"]);
    // Injected before `start()` — the container locks afterwards.
    slugs = alepha.inject(ProjectSlugService);
    router = alepha.inject(ReactRouter);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  // ⚠️ Two segments since Apps v3, and the app half deliberately CONTAINS a
  // hyphen: `acme-east` + `production` and `acme` + `east-production` are two
  // legal rows that a joined slug would render identically, which is why the
  // route never joined them.
  const app = "acme-east";
  const env = "production";

  it("resolves the per-instance page and each of its tabs", ({ expect }) => {
    const params = { projectSlug: "demo", app, env };

    expect(router.path("projectApps", { params })).toBe("/demo/apps");
    expect(router.path("app", { params })).toBe(`/demo/apps/${app}/${env}`);
    expect(router.path("projectAppRedirect", { params })).toBe(
      `/demo/apps/${app}`,
    );
    expect(router.path("appAnalytics", { params })).toBe(
      `/demo/apps/${app}/${env}/analytics`,
    );
    expect(router.path("appVitals", { params })).toBe(
      `/demo/apps/${app}/${env}/vitals`,
    );
    // ⚠️ `:analyticsDimension`, not `:dimension`: the router keeps one key per
    // path position, so two routes naming the same position differently
    // collapse onto one and the inner value arrives missing. This resolving to
    // a full path with nothing unsubstituted is what proves it did not. The
    // same rule is why the two segments above are `:app` and `:env`.
    expect(
      router.path("appAnalyticsDimension", {
        params: { ...params, analyticsDimension: "path" },
      }),
    ).toBe(`/demo/apps/${app}/${env}/analytics/path`);
    expect(router.path("appSettings", { params })).toBe(
      `/demo/apps/${app}/${env}/settings`,
    );
  });

  it("puts one error at /errors/:errorId, beside the inbox", ({ expect }) => {
    const params = { projectSlug: "demo", errorId: "42" };

    expect(router.path("projectErrors", { params })).toBe("/demo/errors");
    expect(router.path("projectError", { params })).toBe("/demo/errors/42");
  });

  // The router remounts a page whose URL param changes. The first message of a
  // new session replaces /sessions/new with the session's URL, and the message
  // box must stay the same element through it (#Q5956).
  it("draws every Agents page in one layout, which their URLs share", ({
    expect,
  }) => {
    const params = { projectSlug: "demo", conversationId: "c1" };
    const urls = {
      projectAgents: "/demo/sessions",
      projectAgentNew: "/demo/sessions/new",
      projectAgentConversation: "/demo/sessions/c1",
    };
    const pages = alepha.inject(ReactPageProvider).getPages();
    for (const [name, url] of Object.entries(urls)) {
      expect(router.path(name, { params })).toBe(url);
      expect(pages.find((it) => it.name === name)?.parent?.name).toBe(
        "agentsLayout",
      );
    }
  });

  it("redirects the sessions' old /agents URLs, query kept (#Q6705)", async ({
    expect,
  }) => {
    const page = alepha
      .inject(ReactPageProvider)
      .getPages()
      .find((it) => it.name === "projectAgentsLegacy");
    const target = async (path: string) => {
      const error = await Promise.resolve(
        page?.loader?.({ url: new URL(path, "http://localhost") } as never),
      ).then(
        () => undefined,
        (it: unknown) => it,
      );
      expect(error).toBeInstanceOf(Redirection);
      return (error as InstanceType<typeof Redirection>).data.redirect;
    };

    expect(await target("/demo/agents")).toBe("/demo/sessions");
    expect(await target("/demo/agents/new")).toBe("/demo/sessions/new");
    expect(await target("/demo/agents/c1?land=12")).toBe(
      "/demo/sessions/c1?land=12",
    );
    // A project may itself be called Agents.
    expect(await target("/agents/agents/c1")).toBe("/agents/sessions/c1");
  });

  it("puts quests under /quests and drops the /p prefix", ({ expect }) => {
    const params = { projectSlug: "demo", shortId: "19" };

    expect(router.path("project", { params })).toBe("/demo");
    expect(router.path("projectQuest", { params })).toBe("/demo/quests/19");
    expect(router.path("projectQuestGraph", { params })).toBe(
      "/demo/quests/19/graph",
    );
    expect(router.path("projectFeedbackRequest", { params })).toBe(
      "/demo/request",
    );
  });

  /**
   * The dimension segment is user input on its way to a query, so the route
   * validates it before anything else sees it. That check is a list, and a
   * list beside an enum is a list that drifts: a seventh leaderboard added to
   * the endpoint and not here would 404 for no visible reason, and one removed
   * from the endpoint and not here would reach it and 400.
   */
  it("validates the dimension segment against exactly what the endpoint takes", ({
    expect,
  }) => {
    expect([...ANALYTICS_DIMENSIONS].sort()).toEqual(
      [...insightsDimensionResourceSchema.shape.dimension.options].sort(),
    );
  });

  /**
   * `page(name)` returns the first page with that name and `add()` does not
   * check, so two pages sharing a name (two packages each declaring a
   * `settings`, say) would leave one of them unreachable by name, silently.
   * The type system cannot see it either: names widen to `string`.
   */
  it("names every page once across the container", ({ expect }) => {
    const names = alepha.primitives($page).map((page) => page.name);
    const duplicates = names.filter(
      (name, index) => names.indexOf(name) !== index,
    );

    expect(names.length).toBeGreaterThan(50);
    expect(duplicates).toEqual([]);
  });

  /**
   * `RouterProvider` keeps ONE param name per path position: two routes
   * naming the same position differently collapse onto one, and the inner
   * value arrives missing. Pages declared in separate packages under
   * `/:projectSlug` can no longer see each other's paths, so this is checked
   * over the compiled table rather than left to each author.
   */
  it("uses one param name per path position", ({ expect }) => {
    const pageApi = alepha.inject(ReactPageProvider);
    const byPosition = new Map<string, Set<string>>();

    for (const page of pageApi.getPages()) {
      const segments = page.match.split("/").filter(Boolean);
      segments.forEach((segment, index) => {
        if (!segment.startsWith(":")) {
          return;
        }
        // The position: every segment before it, params reduced to `:`.
        const position = segments
          .slice(0, index)
          .map((it) => (it.startsWith(":") ? ":" : it))
          .join("/");
        const names = byPosition.get(position) ?? new Set<string>();
        names.add(segment.replace(/\?$/, ""));
        byPosition.set(position, names);
      });
    }

    const clashes = [...byPosition]
      .filter(([, names]) => names.size > 1)
      .map(([position, names]) => `/${position}: ${[...names].join(", ")}`);

    expect(byPosition.size).toBeGreaterThan(3);
    expect(clashes).toEqual([]);
  });

  it("puts a machine's console under its project (#Q5091)", ({ expect }) => {
    const params = { projectSlug: "demo", machineSlug: "ovh-2" };

    expect(router.path("machine", { params })).toBe("/demo/machines/ovh-2");
    expect(router.path("machineIngress", { params })).toBe(
      "/demo/machines/ovh-2/ingress",
    );
  });

  it("resolves every name the navs pass as a plain string", ({ expect }) => {
    // A superset of the params any of these routes declares, so a surviving
    // `:segment` in the result means the route's shape changed — not that this
    // test forgot to supply something.
    const params = {
      projectSlug: "demo",
      app,
      env,
      shortId: "3",
      errorId: "42",
      epicNumber: "7",
      releaseTag: "0.28.0",
      artifactTag: "0.28.0",
      areaId: 1,
      analyticsDimension: "path",
      monitorId: "b0a1c2d3-4e5f-4a6b-8c9d-0e1f2a3b4c5d",
      machineSlug: "ovh-2",
      stack: "shop",
    };

    for (const name of NAV_ROUTE_NAMES) {
      const path = router.path(name, { params });
      expect(path, `${name} should resolve`).toBeTruthy();
      expect(path, `${name} left an unresolved param`).not.toContain(":");
    }
  });

  /**
   * The invariant a root-level `/:projectSlug` creates.
   *
   * Every static first segment in the route table is a name a project could
   * otherwise claim as its slug — `ProjectSlugService.reserved` is what stops
   * that. Adding a root route later without adding its segment there lets a
   * project shadow it: the router tries static children first, so the ROUTE
   * still wins and it is the project that becomes unreachable, silently, for
   * whoever picked that name.
   *
   * This resolves the real route table rather than restating it, so a new
   * root-level page fails here rather than in production.
   */
  it("reserves every static root segment against project slugs", ({
    expect,
  }) => {
    const pageApi = alepha.inject(ReactPageProvider);
    const params = { projectSlug: "demo", app, env, shortId: "3" };

    const unreserved = new Set<string>();
    for (const page of pageApi.getPages()) {
      const path = pageApi.pathname(page.name, { params });
      const first = path.split("/").find(Boolean);
      // Skip the project subtree itself (it resolves to the sample slug) and
      // the wildcard catch-all.
      if (!first || first === "demo" || first.startsWith("*")) {
        continue;
      }
      if (!slugs.isReserved(first)) {
        unreserved.add(first);
      }
    }

    expect(
      [...unreserved].sort(),
      "add these to ProjectSlugService.reserved, or a project can claim them",
    ).toEqual([]);

    // The locale prefixes are root segments too: `routing = "prefix"` makes
    // `/fr/...` the French site, so a project slugged "fr" was swallowed by
    // the locale detection and never reached the project route.
    for (const locale of ["fr", "en"]) {
      expect(slugs.isReserved(locale), locale).toBe(true);
    }
  });

  it("has no project-level Insights route left", ({ expect }) => {
    // Deleted in favour of the per-app tabs. If it comes back, it needs a nav
    // entry too — an orphan route is how the last one rotted. Matched on the
    // message so an unrelated failure cannot pass for this one.
    expect(() => router.path("projectInsights", { params: {} })).toThrow(
      /not found/i,
    );
  });
});
