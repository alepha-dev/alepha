import { PlateLayout, type PlateTab } from "@alepha/ui/shell";
import { useAlepha, useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { NestedView, useRouter, useRouterState } from "alepha/react/router";

import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { ProjectShellRegistry } from "../../../registries/ProjectShellRegistry.ts";
import type { I18n } from "../../../services/I18n.ts";
import { useAtomsVersion } from "../../shared/useAtomsVersion.ts";
import ProjectSettingsBody from "./ProjectSettingsBody.tsx";
import { visibleSettingsTabs } from "./projectSettingsSections.ts";

/**
 * The settings shell: the open section's tabs, and the page.
 *
 * No plate (#Q3607): the breadcrumb and the sidebar's Settings group already
 * name the section, so a title over the tabs was the leaf drawn twice, the
 * reasoning that took the Reports plate away (feedback #2095).
 *
 * There is no second nav rail any more (#Q2565). The sections are children of
 * the Settings entry in the project sidebar, which `ProjectView` builds from
 * the same `ProjectShellRegistry` sections this reads, so the two cannot disagree
 * about what a section holds. A section's pages are tabs here, links rather
 * than state, so back, copy-link and middle-click all work - the Reports
 * pattern.
 *
 * Full width (`ROUTES_FULL_WIDTH`), with the body capped at a readable
 * measure unless the open tab declares `fullWidth` (#Q3658): the ranks
 * matrix and the hosts table want the room, a column of switches does not.
 */
const ProjectSettings = () => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter();
  const routerState = useRouterState();
  const [project] = useStore(currentProjectAtom);
  const shell = useInject(ProjectShellRegistry);
  const alepha = useAlepha();
  const activeRoute = routerState.name ?? "";
  // The module atoms a tab's `available` reads (#Q5262), as ProjectView.
  useAtomsVersion(shell.reads());

  if (!project) {
    return null;
  }

  const found = shell.findSettingsTab(activeRoute);
  const tabs: PlateTab[] = found
    ? visibleSettingsTabs(found.section, project, (atom) =>
        alepha.store.get(atom),
      ).map((tab) => ({
        key: tab.route,
        label: tr(tab.labelKey),
        href: router.path(tab.route, {
          params: { projectSlug: project.slug },
        }),
      }))
    : [];

  const content = (
    <ProjectSettingsBody fullWidth={found?.tab.fullWidth}>
      <NestedView />
    </ProjectSettingsBody>
  );

  // A section with a single visible page (such as Machines or Accounts, #Q5500)
  // needs no folder tab bar above it.
  if (tabs.length <= 1) {
    return (
      <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
        <div
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1); the lint rule does not know scroll containers
          tabIndex={0}
          className="bg-background focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
        >
          {content}
        </div>
      </div>
    );
  }

  return (
    <PlateLayout
      tabsTestId="settings-tabs"
      tabs={tabs}
      active={found?.tab.route ?? activeRoute}
    >
      {content}
    </PlateLayout>
  );
};

export default ProjectSettings;
