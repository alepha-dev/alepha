import { AppShell, type NavGroup } from "@alepha/ui/shell";
import { useAlepha, useInject, useStore } from "alepha/react";
import { useHead } from "alepha/react/head";
import { useI18n } from "alepha/react/i18n";
import { NestedView, useRouter, useRouterState } from "alepha/react/router";
import { History } from "lucide-react";
import {
  type CSSProperties,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";

import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { pageCrumbAtom } from "../../atoms/pageCrumbAtom.ts";
import { pageStatusAtom } from "../../atoms/pageStatusAtom.ts";
import { projectCreateOpenAtom } from "../../atoms/projectCreateOpenAtom.ts";
import {
  lastModePath,
  matchAllowedPath,
  modeEntryPath,
  rememberModePath,
} from "../../helpers/modeHistory.ts";
import {
  PROJECT_MODE_KEY,
  type ProjectModeContribution,
  ProjectShellRegistry,
  SETTINGS_MODE_KEY,
} from "../../registries/ProjectShellRegistry.ts";
import { ShellExtensionRegistry } from "../../registries/ShellExtensionRegistry.ts";
import { ProjectTrail } from "../../services/ProjectTrail.ts";
import HeaderActions from "../shared/header/HeaderActions.tsx";
import HeaderRepositoryButton from "../shared/header/HeaderRepositoryButton.tsx";
import HeaderSearchBar from "../shared/header/HeaderSearchBar.tsx";
import HeaderSearchButton from "../shared/header/HeaderSearchButton.tsx";
import { useAtomsVersion } from "../shared/useAtomsVersion.ts";
import {
  BAND_TONES,
  type CapabilityNavEntry,
  NAV_BANDS,
  type ProjectShellContext,
} from "./capabilityNav.ts";
import ProjectActionsCreateButton from "./ProjectActionsCreateButton.tsx";
import ProjectAiContextPublisher from "./ProjectAiContextPublisher.tsx";
import ProjectInboxButton from "./ProjectInboxButton.tsx";
import ProjectModeSwitch from "./ProjectModeSwitch.tsx";
import ProjectPageSkeleton from "./ProjectPageSkeleton.tsx";
import ProjectRail from "./ProjectRail.tsx";
import ProjectSettingsSidebar, {
  type ProjectSettingsSidebarSection,
} from "./ProjectSettingsSidebar.tsx";
import {
  nextProjectSidebarTransition,
  type ProjectSidebarTransitionState,
} from "./projectSidebarTransition.ts";
import ProjectSwitcher from "./ProjectSwitcher.tsx";
import ProjectSwitcherHeaderIcon from "./ProjectSwitcherHeaderIcon.tsx";
import ProjectViewNavPublisher from "./ProjectViewNavPublisher.tsx";
import { ROUTES_FULL_WIDTH } from "./projectViewRoutes.ts";
import { visibleSettingsTabs } from "./settings/projectSettingsSections.ts";
import ProjectStatusBar from "./status-bar/ProjectStatusBar.tsx";
import { useLeavingProject } from "./useLeavingProject.ts";
import { useProjectGlow } from "./useProjectGlow.ts";

const subscribeHydration = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

const ProjectView = () => {
  const isClient = useSyncExternalStore(
    subscribeHydration,
    getClientSnapshot,
    getServerSnapshot,
  );
  const routerState = useRouterState();
  // Untyped on purpose: this navigates to a name or href a module
  // supplies at runtime (a registry entry, a search row), which core's
  // registered routers cannot name.
  const router = useRouter<any>();
  const alepha = useAlepha();
  const shell = useInject(ProjectShellRegistry);
  const projectOverlays = useInject(ShellExtensionRegistry).projectOverlays();
  const trail = useInject(ProjectTrail);
  const { tr } = useI18n();
  // On the way to another project, the shell describes no page: the one still
  // mounted belongs to the project being left, and the atoms already name the
  // next one, so its sidebar entry, quest log and crumbs would all be wrong.
  const leaving = !!useLeavingProject(routerState.params.projectSlug);
  const name = leaving ? "" : (routerState.name ?? "");
  const aside = shell.asideFor(name);
  // Full width while leaving: a project opens on its dashboard, which is.
  const fullWidth = leaving || ROUTES_FULL_WIDTH.has(name);
  const activeSettings = shell.findSettingsTab(name);

  const [project] = useStore(currentProjectAtom);
  const glow = useProjectGlow(project);
  // Every module atom a registered badge, predicate or breadcrumb reads,
  // subscribed to once: the registered functions read them through
  // `context.get`, never through a hook (#E75, #Q2624).
  useAtomsVersion(shell.reads());
  // A leaf a page names once its own read answers (`usePageCrumb`), and the
  // title that follows it. The head computed the title at the end of the
  // navigation (`ProjectRouter.trailTitle`); a leaf landing after that
  // re-applies it here, from the same trail.
  useStore(pageCrumbAtom);
  const [, setHead] = useHead();
  const title = project ? trail.title(name, routerState.params) : undefined;
  // What the page does now goes first (#Q6544): a tab shows only the start.
  const [pageStatus] = useStore(pageStatusAtom);
  useEffect(() => {
    if (title) {
      setHead({ title: pageStatus ? `${pageStatus} · ${title}` : title });
    }
  }, [title, pageStatus, setHead]);

  const activeMode = shell.modeFor(name);
  // Track mode switches within the same project to derive directional
  // horizontal slide animation for the sidebar body (#Q5619). Initial mount,
  // intra-mode navigation, `leaving` frames, and project switches never slide.
  const [sidebarTransition, setSidebarTransition] =
    useState<ProjectSidebarTransitionState>({
      projectId: project?.id ?? 0,
      modeKey: activeMode.key,
      modeOrder: activeMode.order,
      direction: undefined,
    });
  const nextTransition = nextProjectSidebarTransition(sidebarTransition, {
    leaving,
    projectId: project?.id,
    modeKey: activeMode.key,
    modeOrder: activeMode.order,
  });
  if (nextTransition !== sidebarTransition) {
    setSidebarTransition(nextTransition);
  }
  const currentPath = `${routerState.url.pathname}${routerState.url.search}`;
  useEffect(() => {
    if (!leaving && project && name) {
      rememberModePath(project.slug, activeMode.key, currentPath);
    }
  }, [leaving, project, name, activeMode.key, currentPath]);

  if (!project) {
    return null;
  }

  const context: ProjectShellContext = {
    routeName: name,
    params: routerState.params,
    get: (atom) => alepha.store.get(atom),
  };

  const projectSlug = project.slug;

  // The sidebar, computed from the capability set rather than written as a
  // chain of nine `if (features.x)`. `capabilityNav.ts` is the declaration;
  // this is the only place it is read, and `projectNavAtom` reads THIS, which
  // is what stops the palette disagreeing with the sidebar about what pages
  // exist.
  //
  // Four bands, unlabelled (`NavGroup.label` omitted on purpose, the great
  // rename Task 9):
  //
  //   Dashboard Dashboard
  //   Work      Quests, Kanban, Epics, Feedback, Errors
  //   Record    Folios, Releases, Reports
  //   Ops       Apps, Artifacts, Uptime
  //
  // Work is ordered chosen-then-arrived: Quests and Epics are what you put in,
  // Feedback and Errors turn up on their own and need a verdict. They share
  // one group rather than two, so the separator falls only where the mode
  // changes.
  //
  // ⚠️ The split is NOT "act versus read", whatever earlier comments here
  // said. It is **the work, versus the record of it**. The old wording never
  // survived contact with Folios, which sits in Record and is the most
  // written-to surface in the app.
  //
  // Releases moved back to Record on 2026-08-30, at the owner's request, and
  // this is the SECOND time that entry has moved, so both trips stay written
  // down rather than left for a third. It sat in Record originally because
  // the entity was thin; epic #14 falsified every clause of that and moved it
  // to Work. What that argument got wrong was the axis, not the facts: a
  // release is a record - the named thing you publish, freeze and keep - and
  // attaching an epic to one is a write to a record, exactly as editing a
  // folio is.
  //
  // Groups with no items are dropped by the `.filter` below, so a project with
  // every capability off still renders a clean sidebar: the Dashboard
  // (Settings lives in its own sidebar mode, #Q5603).
  // The hover "+" of a sidebar entry: the create item that names its route,
  // opening exactly what that row of the header's "+" menu opens. The dialog
  // itself stays mounted once, in `ProjectActionsCreateButton`, which reads
  // the same atom. `enabled` carries the capability AND the rank, so a reader
  // who may not create sees the count and no "+".
  const navAction = (route: string) => {
    const create = shell
      .offeredCreates(project, context)
      .find((item) => item.navRoute === route);
    if (!create) return undefined;
    return {
      label: tr(create.labelKey),
      onClick: () => {
        if (create.dialog) {
          alepha.store.set(projectCreateOpenAtom, { key: create.key });
        } else if (create.route) {
          void router.push(create.route, {
            params: { projectSlug: project.slug },
          });
        }
      },
    };
  };

  const toItem = (entry: CapabilityNavEntry): NavGroup["items"][number] => ({
    label: tr(entry.labelKey),
    icon: entry.icon,
    tone: entry.tone ?? BAND_TONES[entry.group],
    href: router.path(entry.route, { params: { projectSlug } }),
    active: entry.activeOn ? entry.activeOn(name) : name === entry.route,
    badge: entry.badge?.(context),
    badgeTone:
      typeof entry.badgeTone === "function"
        ? entry.badgeTone(context)
        : entry.badgeTone,
    action: navAction(entry.route),
  });

  // Core's entries and every module's, narrowed by capability, option,
  // data and rank (`ProjectShellRegistry.offeredNav`).
  const offered = shell.offeredNav(project, context);

  // Sorted by the entry's own `order`, not by which capability it came from:
  // Record reads Folios, Releases, Reports - Knowledge, then Work, then Core -
  // and the capability enum would put Reports first.
  const itemsOf = (group: CapabilityNavEntry["group"]) =>
    offered
      .filter((entry) => entry.group === group)
      .sort((a, b) => a.order - b.order)
      .map(toItem);

  const settingsSections: ProjectSettingsSidebarSection[] = shell
    .settingsSections()
    .flatMap((section) => {
      const tabs = visibleSettingsTabs(section, project, context.get);
      const first = tabs[0];
      if (!first) return [];
      return [
        {
          key: section.key,
          label: tr(section.labelKey),
          icon: section.icon,
          href: router.path(first.route, { params: { projectSlug } }),
          active: activeSettings?.section.key === section.key,
        },
      ];
    });

  // Dashboard is a group of one, above Work, so the separator the groups
  // already draw falls between it and Quests. Settings moved out of the footer
  // into its own sidebar mode entered by the project block's cog (#Q5603),
  // while `publishedNav` keeps every visible settings section listed in the
  // ⌘K command palette in every mode.
  const nav: NavGroup[] = NAV_BANDS.map((band) => ({
    items: itemsOf(band),
  })).filter((group) => group.items.length > 0);
  // A page like the others for ⌘K and for "Back to project", reached from the
  // dashboard's bar rather than from a row of its own (#Q6830).
  const activityHref = router.path("projectActivity", {
    params: { projectSlug },
  });
  const publishedNav: NavGroup[] = [
    ...nav,
    {
      items: [
        {
          label: tr("project.menu.activity"),
          icon: History,
          href: activityHref,
        },
      ],
    },
    ...(settingsSections.length > 0 ? [{ items: settingsSections }] : []),
  ];
  const sidebarStyle = glow
    ? ({ "--lore-project-glow": glow } as CSSProperties)
    : undefined;

  const inSettings = activeMode.key === SETTINGS_MODE_KEY;
  const dashboardHref = router.path("projectDashboard", {
    params: { projectSlug },
  });
  const settingsRootHref = router.path("projectSettingsBanner", {
    params: { projectSlug },
  });
  const allowedProjectPrefixes = [
    ...nav.flatMap((group) =>
      group.items.flatMap((item) =>
        item.href && item.href !== dashboardHref ? [item.href] : [],
      ),
    ),
    `${dashboardHref}/dashboards`,
    activityHref,
  ];
  const resolveProjectHref = (): string => {
    const remembered = lastModePath(projectSlug, PROJECT_MODE_KEY);
    if (
      remembered &&
      matchAllowedPath(remembered, allowedProjectPrefixes, [dashboardHref])
    ) {
      return remembered;
    }
    return dashboardHref;
  };
  // Guarded with `isClient` so SSR and initial hydration agree on `dashboardHref`
  // before reading `sessionStorage`, avoiding a React hydration mismatch on `<Link href>`.
  const backToProjectHref = isClient ? resolveProjectHref() : dashboardHref;
  // The cog always leads to the Settings root (#Q5881): it no longer
  // reopens the last Settings page of the tab (#Q5762).
  const settingsHref = settingsRootHref;

  const headerSubtitle = shell.headerSubtitleFor(project, context);
  const offeredModes = shell.offeredModes(project, context);
  const resolveModeHref = (mode: ProjectModeContribution): string => {
    if (mode.key === PROJECT_MODE_KEY) return resolveProjectHref();
    return modeEntryPath(
      projectSlug,
      mode,
      router.path(mode.landingRoute, { params: { projectSlug } }),
    );
  };
  // Each mode's link (#Q5775), behind the same `isClient` guard as the
  // others: the remembered paths live in `sessionStorage`, so SSR and the
  // first hydration render the landing pages. The active mode links to the
  // page on screen: what is remembered for it is written after this render,
  // so it still names the page before this one.
  const modeHrefs = Object.fromEntries(
    offeredModes.map((mode) => [
      mode.key,
      mode.key === activeMode.key
        ? currentPath
        : isClient
          ? resolveModeHref(mode)
          : mode.key === PROJECT_MODE_KEY
            ? dashboardHref
            : router.path(mode.landingRoute, { params: { projectSlug } }),
    ]),
  );
  const handleSelectMode = (mode: ProjectModeContribution) => {
    if (mode.key === activeMode.key) return;
    void router.push(resolveModeHref(mode));
  };
  const modeSwitch =
    offeredModes.length >= 2 ? (
      <ProjectModeSwitch
        modes={offeredModes}
        activeMode={activeMode.key}
        context={context}
        hrefs={modeHrefs}
        onSelect={handleSelectMode}
      />
    ) : undefined;
  const ActiveSidebar = activeMode.sidebar;
  const sidebarContent = inSettings ? (
    <ProjectSettingsSidebar
      backHref={backToProjectHref}
      sections={settingsSections}
    />
  ) : ActiveSidebar ? (
    <ActiveSidebar />
  ) : undefined;

  // The trail is `ProjectTrail`'s, which the document title reads too
  // (#Q3408): one computation, so the header and the tab cannot disagree.
  // A phone's header has room for one step (`phone.css`): the project's logo
  // and the last step the page's own bar does not show already (#Q6112). The
  // logo opens the project switcher (#Q6374), beside the step's link.
  const crumbs = trail.crumbs(name, routerState.params);
  const phoneStep = crumbs.findLast((crumb) => !crumb.onPage);
  // The open section's icon, before the breadcrumb: the sidebar entry's own
  // tile, or the one of the entry the breadcrumb leads back to (a deployed
  // copy under Apps), a settings section's, or the mode's (Chat, Bots).
  const navItems = nav.flatMap((group) => group.items);
  const sectionItem =
    navItems.find((item) => item.active) ??
    navItems.find((item) =>
      crumbs.slice(1).some((crumb) => !!crumb.href && crumb.href === item.href),
    );
  const topbarIcon = leaving
    ? undefined
    : (sectionItem ??
      (activeMode.key === PROJECT_MODE_KEY
        ? undefined
        : {
            icon: activeSettings?.section.icon ?? activeMode.icon,
            tone: "neutral" as const,
          }));
  const breadcrumbs = crumbs.map((crumb, index) => ({
    // The project, which the sidebar names too.
    optional: index === 0,
    href: crumb.href,
    label: crumb.label,
    before:
      crumb === phoneStep ? (
        <ProjectSwitcherHeaderIcon project={project} />
      ) : undefined,
  }));

  return (
    <>
      {/* Renders nothing; publishes `nav` for the ⌘K palette. Its own
          component because this view returns early above and hooks may not
          sit below a return. */}
      <ProjectViewNavPublisher nav={publishedNav} />
      <ProjectAiContextPublisher />
      {/* A row: the project rail (#Q3366), then the shell. The shell is
          `fill`, so its sidebar is anchored to this wrapper rather than to
          the viewport and sits beside the rail instead of under it. */}
      <div className="flex h-full min-h-0">
        <ProjectRail />
        {/*
          The line between the rail and the shell is the shell's own border,
          not the rail's, so it can turn the corner: the shell reads as a
          window resting beside the rail, with a rounded top-left. Only where
          the rail shows (md and up); below that the shell is the whole page.
        */}
        {/* `md:mt-2 md:border-t` is the frame's top, which the assistant's
            dock slot in `Layout` repeats so the dock lines up (#Q3584).
            The edge is the sidebar's against the page (`SidebarInset`):
            the theme's border colour plus `shadow-sm`, so the two
            separations read as one system (#Q3841). */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden md:mt-2 md:rounded-tl-2xl md:border-t md:border-l md:shadow-sm">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <AppShell
              embedded
              fill
              // `Layout` mounts the bar at the root, which is the only place it can
              // see the transitions that enter and leave this shell. Leaving the
              // default on would draw a second, identical one on top of it.
              //
              // No `actionErrorToaster={false}` beside it, although `Layout` mounts
              // that listener at the root too: `embedded` already skips the shell's
              // own `Toaster` and `ActionErrorToaster`, and the prop is ignored.
              progress={false}
              // The sidebar's edge is dragged to resize it, and folds it to
              // the icon rail, in place of the collapse button (#Q5882).
              sidebarResize
              variant="inset"
              // The page surface. Defined in `main.css` rather than inline because
              // it needs a `.dark` variant: the mockup's dot is near-white, which is
              // invisible over a light page.
              mainClassName="lore-page-dots"
              navStyle="tiles"
              sidebarClassName="lore-project-sidebar"
              sidebarStyle={sidebarStyle}
              brand={
                <ProjectSwitcher
                  subtitle={headerSubtitle}
                  modeSwitch={modeSwitch}
                  settingsActive={inSettings}
                  settingsHref={settingsHref}
                />
              }
              nav={nav}
              sidebarContent={sidebarContent}
              sidebarContentKey={
                leaving
                  ? `${sidebarTransition.projectId}:${sidebarTransition.modeKey}`
                  : `${project.id}:${activeMode.key}`
              }
              sidebarTransitionDirection={
                leaving ? undefined : sidebarTransition.direction
              }
              topbarDense
              topbarIcon={topbarIcon}
              breadcrumbs={breadcrumbs}
              topbarCenter={<HeaderSearchBar />}
              topbarActions={
                <>
                  {/* Through `before`, not as a sibling: that puts the create
              button and the magnifier in the cluster's own flex row, so they
              take its `gap-1` rather than the `gap-2` `AppShell` puts between
              topbar actions, which left a wider gap after the "+" than
              between any other two icons.

              ⚠️ The bell rides the same slot rather than joining
              `AppActions`, and that is a decision rather than convenience:
              that cluster is "the ambient controls EVERY signed-in surface
              carries", and the owner ruled the bell renders in the project
              shell only. A `showInbox` prop on a component whose whole
              argument is that it has no `show` props would be the drift it
              exists to end. `HeaderActions`'s own docstring already settled
              the same question for search: whether a control belongs on a
              surface is the surface's to decide.

              Last node, so the order reads create, search, repository,
              bell, account. */}
                  <HeaderActions
                    before={
                      <>
                        <ProjectActionsCreateButton />
                        <HeaderSearchButton />
                        <HeaderRepositoryButton />
                        <ProjectInboxButton />
                      </>
                    }
                  />
                </>
              }
            >
              {/* The "Quest list | Kanban board" rail used to sit here, as the
          first child of the content area. It is gone: the sidebar carries
          Quests and Kanban as two entries and each page has its own route
          and breadcrumb, so the rail was a second way to do the same
          navigation, under a breadcrumb already saying where you were.

          ⚠️ It existed for two real bugs, and neither may come back. The
          board was once unreachable from the UI at all (#1135), and picking
          it once trapped the project on the board (#1156). Both were fixed
          by making Kanban a ROUTE with a sidebar entry, which is what makes
          the rail redundant rather than merely noisy - so the sidebar entry
          is now the only way in, and Quests must keep landing on the list.
          Nothing may send a bare `/:projectSlug` to the board: the
          `defaultSurface` setting that once could is gone (feedback #2066). */}
              <div className="flex h-full flex-col">
                <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col">
                  <div
                    className={`flex min-h-0 flex-1 flex-col ${aside || fullWidth ? "overflow-hidden" : "overflow-auto"}`}
                  >
                    {aside ? (
                      <div className="flex min-h-0 flex-1">
                        {/* A module's pane, which owns its width, collapse
                    state and breakpoint. */}
                        <aside.component />
                        {/* The list owns its own scroll, so this wrapper must NOT
                  also scroll — a nested `overflow-auto` here showed a spurious
                  scrollbar.

                  `p-2` for the list, which has no padding of its own, and
                  none for the quest detail, which carries the mockup's own
                  28/40/56 and whose sticky header spans the full width by
                  cancelling it with a negative margin. Padding here would
                  inset that header and leave a gutter down both sides of a
                  page designed to be flush. */}
                        <div
                          className={`flex min-h-0 flex-1 flex-col overflow-hidden ${
                            fullWidth ? "" : "p-2"
                          }`}
                        >
                          <NestedView />
                        </div>
                      </div>
                    ) : fullWidth ? (
                      <div className="flex min-h-0 w-full flex-1 flex-col">
                        {/* The page of the project being left unmounts at the
                    click (#Q3823). Hidden instead, it re-rendered when the
                    loader wrote the next project's atoms and fetched its own
                    data for that project, in the batch the next page's read
                    waits on. Nothing needs it to hear the end of the
                    navigation: a project's layout is keyed by its slug, so
                    the next project mounts a view of its own, and a
                    navigation that stays here after all mounts this one
                    again from the committed state. */}
                        {leaving ? <ProjectPageSkeleton /> : <NestedView />}
                      </div>
                    ) : (
                      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col p-2">
                        <NestedView />
                      </div>
                    )}
                  </div>
                </div>
              </div>
              {projectOverlays.map((entry) => (
                <entry.component key={entry.key} />
              ))}
            </AppShell>
          </div>
          <ProjectStatusBar />
        </div>
      </div>
    </>
  );
};

export default ProjectView;
