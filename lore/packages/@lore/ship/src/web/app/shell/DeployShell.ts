import {
  ROUTES_APP,
  ROUTES_STACK,
  lazyPart,
  ProjectBlockerRegistry,
  DashboardPickerRegistry,
  ProjectShellRegistry,
  ProjectStatusBarRegistry,
  ReportsTabRegistry,
  ResourceRailRegistry,
  ResourceTabRegistry,
  hasCapability,
  canInProject,
  capabilityOption,
  currentProjectAtom,
  AssistantSuggestionRegistry,
  SettingsEntriesRegistry,
} from "@lore/core/web";
import { $inject } from "alepha";
import { AppWindow, Box, Bug, Package, Rocket } from "lucide-react";

import { currentErrorCountAtom } from "../atoms/currentErrorCountAtom.ts";
import { currentInstanceAtom } from "../atoms/currentInstanceAtom.ts";
import { currentInstancesAtom } from "../atoms/currentInstancesAtom.ts";
import StatusBarApps from "../components/project/apps/StatusBarApps.tsx";
import { useDashboardApps } from "../components/project/apps/useDashboardApps.ts";
import { useReleaseArtifacts } from "../components/project/artifacts/useReleaseArtifacts.ts";
import { useQuestErrorsRow } from "../components/project/quests/useQuestErrorsRow.tsx";
import { useQuestLiveRow } from "../components/project/quests/useQuestLiveRow.tsx";
import { useReportErrorTypeOptions } from "../components/project/reports/useReportErrorTypeOptions.ts";
import { stackLabel } from "../components/project/stacks/stackLabel.ts";

/**
 * Deploy's part of the project shell, registered on core's
 * `ProjectShellRegistry` (#E75, #Q2624): the Apps, Artifacts and Errors
 * entries, the Apps settings section, New app, the instance breadcrumb, the
 * instances in the palette, the Artifacts tab on a release, the error
 * triage prompt, the dashboard's app picker, and the Delivery tab of Reports.
 * The Quality tab is Build's since #E162.
 */
export class DeployShell {
  protected readonly shell = $inject(ProjectShellRegistry);
  protected readonly statusBar = $inject(ProjectStatusBarRegistry);
  protected readonly tabs = $inject(ResourceTabRegistry);
  protected readonly rails = $inject(ResourceRailRegistry);
  protected readonly pickers = $inject(DashboardPickerRegistry);
  protected readonly blockers = $inject(ProjectBlockerRegistry);
  protected readonly reports = $inject(ReportsTabRegistry);
  protected readonly suggestions = $inject(AssistantSuggestionRegistry);
  protected readonly entries = $inject(SettingsEntriesRegistry);

  constructor() {
    // The assistant's prompts on the Apps list and on an app's every tab,
    // whose layout is `projectApp` (#Q3585).
    this.suggestions.register({
      routes: (name) => name === "projectApps" || name === "projectApp",
      keys: [
        "assistant.suggest.apps.deploys",
        "assistant.suggest.apps.errors",
        "assistant.suggest.apps.silent",
      ],
    });
    // Apps health segment in the desktop project status bar (#Q5518).
    this.statusBar.register({
      key: "apps",
      side: "right",
      order: 20,
      component: StatusBarApps,
    });
    this.shell.registerNav("ship", [
      {
        // ONE entry, pointing at the list. It was a disclosure group with one
        // child per enrolled app; once an instance is something you create
        // freely, that is a list growing without bound in the one piece of
        // chrome that must not.
        route: "projectApps",
        permission: "app:read",
        labelKey: "project.menu.apps",
        icon: AppWindow,
        group: "ops",
        order: 10,
        // ⚠️ BASELINE, with no option. Instances and artifacts are
        // there whenever Apps is on; `track` adds telemetry to them. Gating
        // this entry on `track` would leave a project that deploys elsewhere
        // with no way to reach the copies it has recorded.
        //
        // A monitor's page counts as Apps: Uptime has no entry of its own
        // since monitors belong to an app (#Q3657).
        activeOn: (name) => name === "projectApps" || name === "projectMonitor",
      },
      {
        // Stacks (#E79), behind their own `stacks` option, off by default.
        // An option that owns a nav entry is switched in General >
        // Capabilities, like `uptime`.
        route: "projectStacks",
        permission: "app:read",
        labelKey: "stacks.title",
        icon: Box,
        group: "ops",
        order: 15,
        option: "stacks",
        activeOn: (name) =>
          name === "projectStacks" || ROUTES_STACK.includes(name),
      },
      // No Workflows entry for now (#Q4566, the owner's call): the page
      // (`projectWorkflows`, #Q4366), its API, tools and command stay, and
      // only this link went. It comes back as `route: "projectWorkflows"`,
      // `permission: "app:read"`, `labelKey: "project.menu.workflows"`,
      // `icon: Workflow` (lucide), `group: "ops"`, `order: 18`.
      {
        // Under the `deploy` option (#Q3631): an artifact is a build pushed
        // TO BE DEPLOYED, so a project that does not deploy has no use for
        // the page. It does not hang off `track`: artifacts arrive from CI
        // through `lore artifacts push`, not from anything an instance
        // collects. It moved under Apps on 2026-09-06 at the owner's
        // request - an artifact is a build OF AN APP.
        route: "projectArtifacts",
        permission: "artifact:read",
        labelKey: "project.menu.artifacts",
        icon: Package,
        group: "ops",
        order: 20,
        option: "deploy",
      },
      {
        // Offer an inbox for an app collecting crashes, or for retained
        // open errors. Uptime outages have no sigil, and removing an app
        // must not hide the inbox while its failures still need triage.
        route: "projectErrors",
        permission: "error:read",
        labelKey: "project.menu.errors",
        icon: Bug,
        tone: "danger",
        group: "work",
        order: 50,
        // Existing inbox items stay reachable with tracking off, including
        // outages from monitors that never had a sigil.
        reads: [
          currentProjectAtom,
          currentInstancesAtom,
          currentErrorCountAtom,
        ],
        available: (ctx) =>
          (ctx.get(currentErrorCountAtom)?.count ?? 0) > 0 ||
          (capabilityOption(ctx.get(currentProjectAtom), "ship", "track") &&
            (ctx.get(currentInstancesAtom) ?? []).some((it) =>
              it.sigil?.kinds.includes("errors"),
            )),
        badge: (ctx) => ctx.get(currentErrorCountAtom)?.count || undefined,
        badgeTone: "danger",
      },
    ]);

    // Ship's half of Settings > Quests > Feedback (#Q5174): whether server
    // errors are trusted on arrival and the Ignore rules, Ship's code lent
    // to the tab Plan lists, so Plan never imports it.
    this.entries.register({
      key: "errors",
      order: 20,
      visible: (project) => hasCapability(project, "ship"),
      component: lazyPart(
        () =>
          import("../components/project/settings/ProjectSettingsErrorsPage.tsx"),
      ),
    });

    // After New Release, matching the sidebar's Work then Ops order: an app
    // is where the work is deployed, not part of planning it.
    //
    // ⚠️ Gated on the rank as well as on the capability. Creating an instance
    // is owner-only server-side, so a member shown this item would open a
    // dialog that can only answer 403.
    this.shell.registerCreate({
      key: "app",
      navRoute: "projectApps",
      order: 40,
      labelKey: "project.menu.create-app",
      icon: AppWindow,
      enabled: (project) =>
        hasCapability(project, "ship") && canInProject(project, "app:manage"),
      dialog: lazyPart(
        () => import("../components/project/apps/AppCreateMenuDialog.tsx"),
      ),
    });

    // The app pages contribute the instance as ONE crumb, so the header reads
    // "Project > Apps > acme / east-production": an instance is the pair
    // `(app, env)`, and one crumb says so (#Q2466).
    //
    // It replaced two crumbs, an inert app label and a linked env. There is
    // no app page: `/apps/acme` redirects to a sibling instance, so a link
    // there moved the reader sideways.
    this.shell.registerCrumb({
      order: 10,
      reads: [currentInstanceAtom],
      crumb: (ctx) => {
        const instance = ctx.get(currentInstanceAtom);
        return ROUTES_APP.has(ctx.routeName) && instance
          ? {
              label: `${instance.app} / ${instance.env}`,
              href: ctx.path("app", {
                projectSlug: ctx.projectSlug,
                app: instance.app,
                env: instance.env,
              }),
            }
          : undefined;
      },
    });

    // A stack environment's page ends its trail with its name (#Q4808):
    // "Acme > Stacks > shop-production", the crumb linking to its first
    // tab. Read from the route's own params, so it names the page before
    // the stacks read answers.
    this.shell.registerCrumb({
      order: 14,
      crumb: (ctx) => {
        const stack = ctx.params.stack;
        const env = ctx.params.env;
        return ROUTES_STACK.includes(ctx.routeName) && stack && env
          ? {
              label: stackLabel(stack, env),
              href: ctx.path("stackServices", {
                projectSlug: ctx.projectSlug,
                stack,
                env,
              }),
            }
          : undefined;
      },
    });

    // An artifact page ends its trail with the artifact (#Q3672): "Alepha >
    // Artifacts > shop/latest", "Artifacts" climbing back to the list
    // (`SECTION_HREF_ROUTES`). Read from the route's own params, so the
    // leaf and the document title name the tag before its read answers.
    this.shell.registerCrumb({
      order: 16,
      crumb: (ctx) => {
        const app = ctx.params.app;
        const tag = ctx.params.artifactTag;
        return ctx.routeName === "projectArtifact" && app && tag
          ? { label: `${app}/${tag}` }
          : undefined;
      },
    });

    // ⚠️ Instances are palette rows from the atom, not from the sidebar. They
    // used to BE sidebar children; #1771 collapsed that group to one entry,
    // and dropping the children would have dropped every app out of the
    // palette, leaving the list page as the only door to one. A row is an
    // INSTANCE, so both halves render: three copies of one app would
    // otherwise be three identical rows.
    this.shell.registerPalette({
      reads: [currentInstancesAtom],
      entries: (ctx) =>
        (ctx.get(currentInstancesAtom) ?? []).map((instance) => ({
          label: `${instance.app} / ${instance.env}`,
          href: ctx.path("app", {
            projectSlug: ctx.projectSlug,
            app: instance.app,
            env: instance.env,
          }),
          kind: "app",
        })),
    });

    // A release lists the artifacts built from its tag: a tab on its page,
    // and a count on its plate, its KPIs and its retag warning.
    this.tabs.register({
      resource: "release",
      key: "artifacts",
      order: 50,
      labelKey: "release.tab.artifacts",
      icon: Package,
      useCollection: useReleaseArtifacts,
      component: lazyPart(
        () =>
          import("../components/project/artifacts/ReleaseArtifactsPanel.tsx"),
      ),
      metaKeys: {
        one: "release.meta.artifacts.one",
        many: "release.meta.artifacts.many",
      },
      kpiKeys: {
        label: "release.kpi.artifacts.label",
        some: "release.kpi.artifacts.built",
        none: "release.artifacts.emptyShort",
      },
      retagKeys: {
        one: "release.edit.tagWarning.artifacts.one",
        many: "release.edit.tagWarning.artifacts.many",
      },
    });

    // Where a quest is live (#E154): a row on the quest page's rail, read
    // from the commit each copy's newest succeeded deployment ran.
    this.rails.register({
      resource: "quest",
      key: "live",
      order: 50,
      labelKey: "quest.rail.live",
      icon: Rocket,
      useValue: useQuestLiveRow,
    });

    // Error groups linked to a quest (#Q5385): a row on the quest page's rail.
    this.rails.register({
      resource: "quest",
      key: "errors",
      order: 55,
      labelKey: "quest.rail.errors",
      icon: Bug,
      useValue: useQuestErrorsRow,
    });

    this.pickers.registerApps({ useApps: useDashboardApps });

    this.reports.register({
      route: "reportsDelivery",
      labelKey: "project.reports.nav.delivery",
      order: 9.8,
      needs: "ship",
      requires: "error:read",
      filters: ["period", "compare", "type"],
    });
    this.reports.registerFilter({
      key: "type",
      labelKey: "reports.filter.type",
      emptyKey: "reports.filter.type.all",
      icon: Bug,
      needs: "ship",
      useOptions: useReportErrorTypeOptions,
    });
  }
}
