import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useIsMobile,
  useSidebar,
} from "@alepha/ui";
import { useSettingsDialog } from "@alepha/ui/settings";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { Check, ChevronsUpDown, Home, LayoutGrid, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";

import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { userDockAtom } from "../../atoms/userDockAtom.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";
import { useProjectCreateEntry } from "../shared/useProjectCreateEntry.ts";
import { ProjectCardDialog } from "./ProjectCardDialog.tsx";
import { ProjectRailCard } from "./ProjectRailCard.tsx";
import ProjectSettingsButton from "./ProjectSettingsButton.tsx";
import { RECENT_PROJECTS_CAP } from "./recentProjectsCap.ts";

export interface ProjectSwitcherProps {
  /**
   * Optional small muted subtitle rendered below the project title (e.g.
   * latest released version, #Q5709).
   */
  subtitle?: ReactNode;
  /**
   * Optional mode switch rendered underneath the project title inside the
   * same frame (#Q5577).
   */
  modeSwitch?: ReactNode;
  /**
   * Whether a settings route is currently active, lighting the cog button
   * (#Q5603).
   */
  settingsActive?: boolean;
  /**
   * Where the cog in the project block leads, Settings mode (#Q5603): a link
   * (#Q5762), absent when the rank sees no settings.
   */
  settingsHref?: string;
}

/**
 * The top project block of the sidebar (#Q5577).
 *
 * One frame holding the project's icon and name, and — when two or more
 * sidebar modes are offered — the neutral frameless mode switch beneath it.
 *
 * On desktop the project's icon and name are one unstyled button opening the
 * project card (#Q4834, back with #Q5785): switching projects is the rail's
 * job there (#Q3374). Collapsed to the icon rail, the icon alone opens the
 * same card. On a phone, where the rail is
 * hidden (`useIsMobile` breaks at 768px, the rail's `md`), the title row stays
 * the project dropdown trigger inside the same frame.
 *
 * ⚠️ One or the other, never both hidden by CSS: two copies of the title
 * would make every `getByText(title)` in the e2e suite ambiguous.
 */
const ProjectSwitcher = (props: ProjectSwitcherProps) => {
  const { tr } = useI18n();
  const router = useRouter();
  const account = useSettingsDialog("account");
  const [project] = useStore(currentProjectAtom);
  const [overview] = useStore(userProjectsAtom);
  const create = useProjectCreateEntry();
  const [dock] = useStore(userDockAtom);
  const isMobile = useIsMobile();
  const { state } = useSidebar();
  const collapsed = !isMobile && state === "collapsed";
  const [card, setCard] = useState(false);

  if (!project) {
    return null;
  }

  const frameClassName =
    "border-sidebar-border/80 bg-card/65 flex flex-col gap-1 rounded-lg border p-1 transition-[padding,background-color,border-color] group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:border-transparent group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:p-0 dark:bg-white/[0.03]";

  if (!isMobile) {
    return (
      <div data-slot="project-block" className={frameClassName}>
        <div
          data-testid="project-title"
          className="flex h-10 min-w-0 items-center justify-between gap-1 px-1 group-data-[collapsible=icon]:h-8 group-data-[collapsible=icon]:w-8 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:overflow-hidden group-data-[collapsible=icon]:px-0"
        >
          {/* The trigger draws nothing of its own at rest (#Q5785): the
              block keeps its design, and only the cursor and the focus ring
              tell it is a button. The ring is inset: collapsed, the row is
              the icon's size and clips anything drawn outside it. Its name
              starts with the project's, the words on screen (WCAG 2.5.3). */}
          <button
            type="button"
            data-testid="project-card-trigger"
            aria-haspopup="dialog"
            aria-label={tr("project.card.open", { args: [project.title] })}
            onClick={() => setCard(true)}
            className="focus-visible:ring-ring/50 min-w-0 cursor-pointer rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset"
          >
            <ProjectRailCard
              compact
              project={project}
              title={<span className="font-semibold">{project.title}</span>}
              subtitle={props.subtitle}
            />
          </button>
          <ProjectCardDialog
            project={project}
            open={card}
            onOpenChange={setCard}
          />
          {!collapsed && props.settingsHref && (
            <ProjectSettingsButton
              active={Boolean(props.settingsActive)}
              href={props.settingsHref}
            />
          )}
        </div>
        {props.modeSwitch}
        {collapsed && props.settingsHref && (
          <ProjectSettingsButton
            active={Boolean(props.settingsActive)}
            collapsed
            href={props.settingsHref}
          />
        )}
      </div>
    );
  }

  const projects = overview?.projects ?? [];
  const maxProjects = create.maxProjects;
  // The rest, most recently updated first — NOT the first ten
  // alphabetically. This list used to be sorted by title, which is right for a
  // complete list (you scan it for a name you know) and wrong for a truncated
  // one: capping an alphabetical sort answers "which ten come first in the
  // alphabet", a question nobody asked, and hides everything from S onwards
  // forever.
  //
  // Archived projects are left out (#Q2601), except the one you are looking
  // at: it still needs its checkmark, and its URL keeps working.
  const byRecency = projects
    .filter((it) => !it.archivedAt || it.id === project.id)
    .sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : 1));
  // Pinned projects first, in dock order, then the rest by recency (#E139,
  // #Q3441): the phone's switcher is the dock's stand-in, so it agrees with
  // the dock. Every pin is listed, so the cap only trims the rest.
  const byId = new Map(byRecency.map((it) => [it.id, it]));
  const pinned = (dock ?? [])
    .map((id) => byId.get(id))
    .filter((it) => it !== undefined && !it.archivedAt)
    .map((it) => it!);
  const pinnedIds = new Set(pinned.map((it) => it.id));
  const ordered = [
    ...pinned,
    ...byRecency.filter((it) => !pinnedIds.has(it.id)),
  ];
  const cap = Math.max(RECENT_PROJECTS_CAP, pinned.length);
  const recent = ordered.slice(0, cap);
  // The project you are LOOKING AT has to be in the menu, or the switcher
  // shows no checkmark and reads as though you are nowhere. Swap it in for
  // the last of the rest rather than appending, so the cap holds.
  if (!recent.some((it) => it.id === project.id)) {
    const current = byRecency.find((it) => it.id === project.id);
    if (current) recent.splice(cap - 1, 1, current);
  }
  const hasMore = projects.length > recent.length;

  return (
    <div data-slot="project-block" className={frameClassName}>
      <div className="flex min-w-0 items-center gap-1 pe-1">
        <DropdownMenu>
          <DropdownMenuTrigger
            data-testid="project-switcher"
            render={
              <button
                type="button"
                className="hover:bg-hover-weak text-foreground focus-visible:ring-ring/50 flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-md px-1 text-left transition-colors outline-none focus-visible:ring-2"
              />
            }
          >
            <ProjectIcon
              fileId={project.icon}
              title={project.title}
              seed={project.slug}
              className="size-8 shrink-0 rounded-lg"
            />
            <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
              <span className="truncate font-semibold">{project.title}</span>
              {props.subtitle && (
                <span
                  data-testid="project-switcher-subtitle"
                  className="text-muted-foreground truncate text-xs leading-tight"
                >
                  {props.subtitle}
                </span>
              )}
            </div>
            <ChevronsUpDown className="text-muted-foreground ml-auto size-4 shrink-0" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            side="bottom"
            sideOffset={4}
            className="min-w-56"
          >
            <DropdownMenuItem render={<Link href={router.path("home")} />}>
              <Home className="size-4" />
              {tr("home.nav")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {recent.map((c) => {
              const isActive = c.id === project.id;
              return (
                <DropdownMenuItem
                  key={c.id}
                  render={
                    <Link
                      href={router.path("project", {
                        params: { projectSlug: c.slug },
                      })}
                    />
                  }
                >
                  <ProjectIcon
                    fileId={c.icon}
                    title={c.title}
                    seed={c.slug}
                    className="size-6"
                  />
                  <span className="flex-1 truncate">{c.title}</span>
                  {isActive && <Check className="size-4" />}
                </DropdownMenuItem>
              );
            })}
            {hasMore && (
              <DropdownMenuItem
                data-testid="switcher-all-projects"
                onClick={() => account.open("projects")}
              >
                <LayoutGrid className="size-4" />
                {tr("account.projects.see-all")}
              </DropdownMenuItem>
            )}
            {create.state !== "hidden" && <DropdownMenuSeparator />}
            {create.state === "hidden" ? null : create.state === "shown" ? (
              <DropdownMenuItem
                render={<Link href={router.path("projectCreate")} />}
              >
                <Plus className="size-4" />
                {tr("home.create-project")}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem disabled>
                <Plus className="size-4" />
                <div className="flex flex-col">
                  <span>{tr("home.create-project")}</span>
                  {maxProjects && (
                    <span className="text-muted-foreground text-xs">
                      {tr("home.create-project.max", {
                        args: [String(maxProjects)],
                      })}
                    </span>
                  )}
                </div>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {props.settingsHref && (
          <ProjectSettingsButton
            active={Boolean(props.settingsActive)}
            href={props.settingsHref}
          />
        )}
      </div>
      {props.modeSwitch}
    </div>
  );
};

export default ProjectSwitcher;
