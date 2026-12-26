import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@alepha/ui";
import { useSettingsDialog } from "@alepha/ui/settings";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { Check, Home, LayoutGrid, Plus } from "lucide-react";

import type { ProjectResource } from "../../../../api/schemas/projectResourceSchema.ts";
import { userDockAtom } from "../../atoms/userDockAtom.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";
import { useProjectCreateEntry } from "../shared/useProjectCreateEntry.ts";
import { RECENT_PROJECTS_CAP } from "./recentProjectsCap.ts";

export interface ProjectSwitcherMenuProps {
  /**
   * The project being looked at, which carries the check mark.
   */
  project: ProjectResource;
}

/**
 * What the phone's project switcher lists: Home, the pinned projects in dock
 * order, the recent ones, All projects and New project. The content of a
 * `DropdownMenu`, whose trigger is the caller's: the sidebar's block
 * (`ProjectSwitcher`) or the header's icon (`ProjectSwitcherHeaderIcon`),
 * one menu for both (#Q6374).
 */
const ProjectSwitcherMenu = (props: ProjectSwitcherMenuProps) => {
  const { tr } = useI18n();
  const router = useRouter();
  const account = useSettingsDialog("account");
  const [overview] = useStore(userProjectsAtom);
  const [dock] = useStore(userDockAtom);
  const create = useProjectCreateEntry();
  const project = props.project;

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
        <DropdownMenuItem render={<Link href={router.path("projectCreate")} />}>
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
  );
};

export default ProjectSwitcherMenu;
