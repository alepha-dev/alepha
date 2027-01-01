import {
  PROJECT_MODE_KEY,
  ProjectShellRegistry,
  ROUTES_APP,
  ROUTES_FULL_WIDTH,
  ROUTES_SETTINGS,
  SECTION_HREF_ROUTES,
  SECTION_LABEL_KEYS,
  SETTINGS_MODE_KEY,
} from "@lore/core/web";
import { Alepha, AlephaError } from "alepha";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { describe, expect, it } from "vitest";

import { type LoreRouter, bootLore } from "./fixtures/bootLore.ts";

/**
 * Route names are plain strings, so a tab added to `AppRouter` and to
 * `AppLayout` but not to the shell's route tables is not a compile error. It
 * is a page in the centred column while its siblings run full width, a
 * sidebar that no longer highlights the open app, and an "Apps" crumb that
 * goes dead. The Explore tab shipped exactly that way (quest #1689).
 *
 * The names are read off the router rather than listed here: a list in the
 * spec would be one more copy of the same strings, and the point is that the
 * router stays the only copy anyone has to edit.
 */
describe("projectViewRoutes", () => {
  /**
   * A shell route's own name plus the names of every tab declared under it,
   * read off the real router. Listing them here instead would be one more
   * copy of the same strings, and the point is that the router stays the only
   * copy anyone has to edit.
   */
  const pageNamesUnder = async (shell: string): Promise<string[]> => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    bootLore(alepha, ["routes"]);
    await alepha.start();

    const pages = [...alepha.primitives($page)];
    const parent = pages.find((it) => it.name === shell);
    if (!parent) {
      throw new AlephaError(`no router declares a ${shell} page`);
    }
    const children = parent.options.children ?? [];
    const listed = typeof children === "function" ? children() : children;
    // And every page that names this one as its `parent` (`$pageProject`,
    // #Q2609): the way `ReactPageProvider` composes the tree.
    const adopted = pages.filter((it) => it.options.parent === parent);
    return [parent.name, ...[...listed, ...adopted].map((it) => it.name)];
  };

  it("registers the per-app page and every tab under it", async () => {
    const names = await pageNamesUnder("projectApp");

    for (const name of names) {
      expect(ROUTES_APP.has(name), `${name} is missing from ROUTES_APP`).toBe(
        true,
      );
      expect(
        ROUTES_FULL_WIDTH.has(name),
        `${name} is missing from ROUTES_FULL_WIDTH`,
      ).toBe(true);
      expect(
        SECTION_HREF_ROUTES[name],
        `${name} has no Apps crumb in SECTION_HREF_ROUTES`,
      ).toBe("projectApps");
      expect(
        SECTION_LABEL_KEYS[name],
        `${name} has no section label in SECTION_LABEL_KEYS`,
      ).toBe("project.menu.apps");
    }
  });

  it("lays out every settings page as the settings shell, under a Settings crumb and Settings sidebar mode (#Q4063, #Q5603)", async () => {
    const alepha = Alepha.create()
      .with(AlephaReactRouter)
      .with(ProjectShellRegistry);
    bootLore(alepha, ["routes"]);
    await alepha.start();
    const shell = alepha.inject(ProjectShellRegistry);
    const pages = [...alepha.primitives($page)];
    const parent = pages.find((it) => it.name === "projectSettings")!;
    const children = parent.options.children ?? [];
    const listed = typeof children === "function" ? children() : children;
    const adopted = pages.filter((it) => it.options.parent === parent);
    const names = [
      parent.name,
      ...[...listed, ...adopted].map((it) => it.name),
    ];

    // The page that shipped missing from the list. Delete this line only
    // when the page itself leaves the router.
    expect(names).toContain("projectSettingsErrors");

    for (const name of names) {
      expect(
        ROUTES_SETTINGS.has(name),
        `${name} is missing from ROUTES_SETTINGS`,
      ).toBe(true);
      expect(
        ROUTES_FULL_WIDTH.has(name),
        `${name} is missing from ROUTES_FULL_WIDTH (ROUTES_SETTINGS)`,
      ).toBe(true);
      expect(
        SECTION_LABEL_KEYS[name],
        `${name} has no Settings crumb in SECTION_LABEL_KEYS (ROUTES_SETTINGS)`,
      ).toBe("project.menu.settings");
      expect(
        shell.modeFor(name).key,
        `${name} must activate Settings sidebar mode so it never overwrites Project's remembered path`,
      ).toBe(SETTINGS_MODE_KEY);
    }

    expect(shell.modeFor("projectDashboard").key).toBe(PROJECT_MODE_KEY);
    await alepha.stop();
  });

  /**
   * The job page is a detail shell with an aside whose tabs each scroll in
   * their pane (#Q4295). In the centred column the outer wrapper scrolled
   * instead, taking the aside and the tab strip with it.
   */
  it("runs an agent job full width, so its panes own their scroll (#Q4295)", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    bootLore(alepha, ["routes"]);
    await alepha.start();
    const names = [...alepha.primitives($page)].map((it) => it.name);
    expect(names).toContain("projectJob");
    expect(ROUTES_FULL_WIDTH.has("projectJob")).toBe(true);
  });

  /**
   * Activity is a leaf: `/` under the project is the whole section, so an
   * href in the map would link the page to itself. (The inbox was the other
   * example until it moved into the account dialog, #Q3564.)
   */
  it("gives Activity an inert crumb", () => {
    expect(SECTION_HREF_ROUTES.projectActivity).toBeUndefined();
  });

  it("keeps Chat and Agents section crumbs inert so only the project root links (#Q5637)", () => {
    expect(SECTION_HREF_ROUTES.projectChat).toBeUndefined();
    expect(SECTION_HREF_ROUTES.projectChatRoom).toBeUndefined();
    expect(SECTION_HREF_ROUTES.projectAgents).toBeUndefined();
    expect(SECTION_HREF_ROUTES.projectAgentNew).toBeUndefined();
    expect(SECTION_HREF_ROUTES.projectAgentConversation).toBeUndefined();
  });

  /**
   * ⚠️ **The net that did not exist.** This spec walked `projectApp` and
   * `projectReports` and nothing else, so a `$page` added under the `project`
   * shell and left out of `SECTION_LABEL_KEYS` was caught by nothing: it
   * renders with a breadcrumb that stops one level short, silently, which is
   * the Explore-tab failure (#1689) one shell up.
   *
   * It went red on `projectQuestGraph` the first time it ran, which had had no
   * label entry since it shipped. That was fixed rather than excused - see the
   * note on it in `projectViewRoutes.ts` - because it is a page under Quests
   * exactly as `projectQuest` is.
   *
   * Two routes are deliberately absent and are named here rather than skipped
   * silently: `projectSettings` and `projectApp` are SHELLS whose leaves carry
   * the crumb, and `projectAppRedirect` never paints.
   */
  it("gives every page under the project shell a section label", async ({
    expect,
  }) => {
    const names = await pageNamesUnder("project");

    // The route this quest added, named explicitly: a loop over whatever the
    // router happens to hold would still pass if the dashboard vanished.
    expect(names).toContain("projectDashboard");
    // A named dashboard renders the same page (#Q3300): full width, and the
    // same inert crumb.
    expect(names).toContain("projectDashboardNamed");
    expect(ROUTES_FULL_WIDTH.has("projectDashboardNamed")).toBe(true);
    expect(SECTION_LABEL_KEYS.projectDashboardNamed).toBe(
      "project.menu.dashboard",
    );
    expect(SECTION_HREF_ROUTES.projectDashboardNamed).toBeUndefined();

    /**
     * A shell contributes no crumb of its own; its leaves do. `ProjectView`
     * only ever reads the ACTIVE leaf, so a shell without a label is not a
     * broken page - but naming them here keeps the exemption a decision
     * rather than a hole.
     */
    const shells = new Set([
      "project",
      "projectApp",
      "projectReports",
      "projectSettings",
      // The layout every Agents page is drawn by (#Q5956).
      "agentsLayout",
      // Redirects in its loader and never paints.
      "projectAppRedirect",
    ]);

    for (const name of names) {
      if (shells.has(name)) continue;
      expect(
        SECTION_LABEL_KEYS[name],
        `${name} has no section label in SECTION_LABEL_KEYS`,
      ).toBeTruthy();
    }
  });

  /**
   * The project root, and the two prohibitions it carries.
   */
  it("puts the dashboard at the project root and Activity one path down", async () => {
    const alepha = Alepha.create().with(AlephaReactRouter);
    bootLore(alepha, ["routes"]);
    await alepha.start();

    const router = alepha.inject(ReactRouter<LoreRouter>);

    // ⚠️ The board owns `/` by BEING the page at `/`. Nothing redirects there
    // and it redirects nowhere: a loader redirect on the project root is the
    // shape #156 was about, and a per-project landing setting is the one
    // feedback #2066 rejected.
    // `/demo`, the project root: a `path: "/"` child of the project shell is
    // the shell's own URL, with no trailing slash since #Q3582. The move from
    // Activity changed the route NAME at `/` and nothing about the URL a bare
    // project link resolves to.
    expect(
      router.path("projectDashboard", { params: { projectSlug: "demo" } }),
    ).toBe("/demo");
    expect(
      router.path("projectActivity", { params: { projectSlug: "demo" } }),
    ).toBe("/demo/activity");

    await alepha.stop();
  });

  /**
   * Reports is the same trap one page over, and it fell into it (#1748, from
   * feedback #2079: "It must be 100% width, 100% height, and scroll only the
   * content of the page"). It has been on `PlateLayout` since #1693 - a
   * full-width plate over tabs that owns its own scroll - while none of its
   * five route names was in `ROUTES_FULL_WIDTH`, so `ProjectView` capped it at
   * `max-w-5xl` and left the OUTER container on `overflow-auto`: the plate sat
   * in a centred column and the whole page scrolled under it.
   *
   * `ProjectView` only ever reads the active LEAF, so the shell being here is
   * belt and braces - and that is the point, since a set naming four of the
   * five is a trap for whoever adds the sixth.
   */
  it("runs Reports and every tab under it full width", async () => {
    const names = await pageNamesUnder("projectReports");

    // The four that exist today. Not a closed list - the loop below is - but
    // enough that deleting one is a decision rather than an accident.
    expect(names).toEqual(
      expect.arrayContaining([
        "projectReports",
        "reportsFlow",
        "reportsQuests",
        "reportsMembers",
        "reportsQuality",
        "reportsBuild",
      ]),
    );

    for (const name of names) {
      expect(
        ROUTES_FULL_WIDTH.has(name),
        `${name} is missing from ROUTES_FULL_WIDTH`,
      ).toBe(true);
    }
  });
});
