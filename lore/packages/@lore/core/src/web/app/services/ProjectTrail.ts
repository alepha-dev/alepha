import { $inject, Alepha } from "alepha";
import { I18nProvider } from "alepha/react/i18n";
import { ReactRouter } from "alepha/react/router";

import type { ProjectResource } from "../../../api/schemas/projectResourceSchema.ts";
import { currentProjectAtom } from "../atoms/currentProjectAtom.ts";
import { pageCrumbAtom } from "../atoms/pageCrumbAtom.ts";
import {
  SECTION_HREF_ROUTES,
  SECTION_LABEL_KEYS,
  SECTION_TRAILS,
} from "../components/project/projectViewRoutes.ts";
import type { SettingsTab } from "../components/project/settings/projectSettingsSections.ts";
import {
  canInProject,
  type ProjectRankSource,
} from "../helpers/projectRank.ts";
import { ProjectShellRegistry } from "../registries/ProjectShellRegistry.ts";

/**
 * One step of a project page's trail: what the breadcrumb shows, and where it
 * leads when it is not the page already open.
 */
export interface ProjectTrailCrumb {
  label: string;
  href?: string;
  /**
   * What the document title says in place of `label` (`pageCrumbAtom.title`).
   */
  title?: string;
  /**
   * The page's own bar shows it (`pageCrumbAtom.onPage`).
   */
  onPage?: boolean;
}

/**
 * A project page's trail (#Q3408): the project, its section, a settings
 * page's section and tab (or the crumbs `SECTION_TRAILS` spells out, #Q4582),
 * then the leaves the modules contribute (a host, `#12`, a release tag, an
 * area's name).
 *
 * The ONE place it is computed. `ProjectView` draws it as the breadcrumb, and
 * `ProjectRouter`'s `$head({ afterPages })` joins the same labels into the
 * document title, so the two cannot drift: the host console used to read
 * "Acme > Hosts > ovh" in the header and "Acme › ovh › Overview" in the tab.
 *
 * Reads the store directly, through the atoms the contributions name, so it
 * answers the same from a component and from the head, which runs outside
 * React once every loader has set its atom.
 */
export class ProjectTrail {
  protected readonly alepha = $inject(Alepha);
  protected readonly shell = $inject(ProjectShellRegistry);
  protected readonly i18n = $inject(I18nProvider);
  // Untyped on purpose: the trail names routes a module registers at
  // runtime, which core's registered routers cannot name.
  protected readonly router = $inject(ReactRouter<any>);

  /**
   * The trail of the page `routeName` with `params`, or `[]` outside a
   * project.
   */
  public crumbs(
    routeName: string,
    params: Record<string, string | undefined>,
  ): ProjectTrailCrumb[] {
    const project = this.alepha.store.get(currentProjectAtom);
    if (!project) return [];
    const projectSlug = project.slug;
    const tr = (key: string) => this.i18n.tr(key as any);

    const crumbs: ProjectTrailCrumb[] = [
      {
        label: project.title,
        href: this.router.path("project", { params: { projectSlug } }),
      },
    ];
    // A section spelled out crumb by crumb (#Q4582) replaces both the
    // section and the Settings one.
    const trail = SECTION_TRAILS[routeName];
    if (trail) {
      for (const step of trail) {
        crumbs.push({
          label: tr(step.labelKey),
          href: step.route
            ? this.router.path(step.route, { params: { projectSlug } })
            : undefined,
        });
      }
    } else {
      // Kanban is a view of `projectQuests`, not its own section: the trail
      // reads "Quests" whichever view is active, as the sidebar's one entry.
      const sectionKey = SECTION_LABEL_KEYS[routeName];
      if (sectionKey) {
        const sectionRoute = SECTION_HREF_ROUTES[routeName];
        crumbs.push({
          label: tr(sectionKey),
          href: sectionRoute
            ? this.router.path(sectionRoute, { params: { projectSlug } })
            : undefined,
        });
      }
      this.pushSettings(crumbs, routeName, project);
    }
    // A detail page's own leaf, each contributed by the module that owns
    // the page.
    for (const contribution of this.shell.crumbContributions()) {
      const crumb = contribution.crumb({
        routeName,
        params,
        get: (atom) => this.alepha.store.get(atom),
        projectSlug,
        path: (route, routeParams) =>
          this.router.path(route, {
            params: { projectSlug, ...routeParams },
          }),
      });
      if (crumb) {
        crumbs.push(
          "labelKey" in crumb
            ? { label: tr(crumb.labelKey), href: crumb.href }
            : crumb,
        );
      }
    }
    // The leaf a page named for itself once its own read answered
    // (`usePageCrumb`), for the open page only.
    const leaf = this.alepha.store.get(pageCrumbAtom);
    if (leaf && leaf.routeName === routeName) {
      crumbs.push({
        label: leaf.label,
        title: leaf.title,
        onPage: leaf.onPage,
      });
    }
    return crumbs;
  }

  /**
   * A settings page's section, "Project › Settings › Members", then its tab
   * unless it is the section's first, which stops at the section: "Settings ›
   * Members › Ranks" (#Q5902). Each links to its own page, except when that
   * is the page already open, so a page under a list ("Bots › Alfred") climbs
   * back to it (#Q5900).
   */
  protected pushSettings(
    crumbs: ProjectTrailCrumb[],
    routeName: string,
    project: ProjectResource & ProjectRankSource,
  ): void {
    const active = this.shell.findSettingsTab(routeName);
    if (!active) return;
    // No link either to a tab the reader's rank does not open.
    const href = (tab: SettingsTab) =>
      tab.route !== routeName &&
      (!tab.requires || canInProject(project, tab.requires))
        ? this.router.path(tab.route, { params: { projectSlug: project.slug } })
        : undefined;
    const [first] = active.section.tabs;
    const section = this.i18n.tr(active.section.labelKey as any);
    // A page whose own crumb already names its section gets no second one.
    if (first && crumbs.at(-1)?.label !== section) {
      crumbs.push({ label: section, href: href(first) });
    }
    if (active.tab !== first) {
      crumbs.push({
        label: this.i18n.tr(active.tab.labelKey as any),
        href: href(active.tab),
      });
    }
  }

  /**
   * The document title of that page: the trail's labels, in order, as the
   * breadcrumb reads them, but for a leaf the breadcrumb shortens.
   */
  public title(
    routeName: string,
    params: Record<string, string | undefined>,
  ): string | undefined {
    const crumbs = this.crumbs(routeName, params);
    return crumbs.length > 0
      ? crumbs.map((crumb) => crumb.title ?? crumb.label).join(" › ")
      : undefined;
  }
}
