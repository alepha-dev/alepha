import { DropdownMenu, DropdownMenuTrigger } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { ProjectResource } from "../../../../api/schemas/projectResourceSchema.ts";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";
import ProjectSwitcherMenu from "./ProjectSwitcherMenu.tsx";

export interface ProjectSwitcherHeaderIconProps {
  /**
   * The project the page belongs to.
   */
  project: ProjectResource;
}

/**
 * The project's icon at the top left of a phone's header, which opens the
 * project switcher (#Q6374). Hidden from `md` up, where the rail switches.
 *
 * It sits before the breadcrumb step's link, never in it: a button inside an
 * `<a>` is invalid, and a tap would follow the link. `lore-phone-step` marks
 * the one step `phone.css` keeps.
 */
const ProjectSwitcherHeaderIcon = (props: ProjectSwitcherHeaderIconProps) => {
  const { tr } = useI18n();
  const project = props.project;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="project-switcher-icon"
        aria-label={tr("project.switcher.open", { args: [project.title] })}
        render={
          <button
            type="button"
            className="lore-phone-step focus-visible:ring-ring/50 flex size-10 shrink-0 items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-inset md:hidden"
          />
        }
      >
        <ProjectIcon
          fileId={project.icon}
          title={project.title}
          seed={project.slug}
          className="size-7"
        />
      </DropdownMenuTrigger>
      <ProjectSwitcherMenu project={project} />
    </DropdownMenu>
  );
};

export default ProjectSwitcherHeaderIcon;
