import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@alepha/ui";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { Settings2 } from "lucide-react";
import type { ReactNode } from "react";

import type { ProjectResource } from "../../../../api/schemas/projectResourceSchema.ts";
import { repositoryWebUrl } from "../../../../api/schemas/repositoryForge.ts";
import { capabilityRegistry } from "../../services/capabilityRegistry.ts";
import type { I18n } from "../../services/I18n.ts";
import { hasCapability } from "../../services/projectCapabilities.ts";
import { canInProject } from "../../services/projectRank.ts";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";

export interface ProjectCardDialogProps {
  /**
   * The project open, as `currentProjectAtom` holds it.
   */
  project: ProjectResource & { memberCount?: number; permissions?: string[] };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The project's card (#Q4834), opened from the title at the top of the
 * sidebar: its icon large, its title and slug, and the facts it carries
 * (repository, members, creation date, capabilities on), an absent one left
 * out. Read-only; a member who may edit the project gets a link to Settings.
 *
 * The title here only exists while the dialog is open, so the sidebar's
 * `project-title` stays the one copy of it on the page otherwise.
 */
export const ProjectCardDialog = (props: ProjectCardDialogProps) => {
  const { tr } = useI18n<I18n, "en">();
  const dt = useInject(DateTimeProvider);
  const router = useRouter();
  const { project } = props;
  const canEdit = canInProject(project, "project:update");
  // Its web page, as the header's Git button links it: an http(s) URL with
  // any credential stripped, or GitHub's ssh form; anything else, no row.
  const repository = repositoryWebUrl(project.repositoryUrl);
  // In the registry's order, the one Settings > Capabilities draws.
  const capabilities = capabilityRegistry
    .all()
    .filter((it) => hasCapability(project, it.key));

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        className="overflow-hidden p-0 sm:max-w-md"
        data-testid="project-card"
      >
        <div className="from-primary/15 via-primary/5 flex flex-col items-center gap-3 bg-gradient-to-b to-transparent px-6 pt-8 pb-4 text-center">
          <ProjectIcon
            fileId={project.icon}
            title={project.title}
            seed={project.slug}
            className="ring-background size-24 rounded-3xl shadow-lg ring-4"
          />
          <div className="flex flex-col gap-0.5">
            <DialogTitle className="text-xl font-semibold">
              {project.title}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground font-mono text-xs">
              /{project.slug}
            </DialogDescription>
          </div>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 px-6 pb-2 text-sm">
          {repository ? (
            <Fact label={tr("project.card.repository")}>
              <a
                href={repository}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary truncate hover:underline"
                data-testid="project-card-repository"
              >
                {repository.replace(/^https?:\/\//, "")}
              </a>
            </Fact>
          ) : null}
          {project.memberCount !== undefined ? (
            <Fact label={tr("project.card.members")}>
              <span data-testid="project-card-members">
                {project.memberCount}
              </span>
            </Fact>
          ) : null}
          <Fact label={tr("project.card.created")}>
            <span data-testid="project-card-created">
              {dt.of(project.createdAt).format("LL")}
            </span>
          </Fact>
          {capabilities.length ? (
            <Fact label={tr("project.card.capabilities")}>
              <span
                className="flex flex-wrap gap-1"
                data-testid="project-card-capabilities"
              >
                {capabilities.map((it) => (
                  <Badge key={it.key} variant="secondary">
                    {tr(it.labelKey)}
                  </Badge>
                ))}
              </span>
            </Fact>
          ) : null}
        </dl>
        {canEdit ? (
          <div className="flex justify-end border-t px-6 py-3">
            <Button
              variant="minimal"
              size="sm"
              nativeButton={false}
              render={
                <Link
                  href={router.path("projectSettingsBanner", {
                    params: { projectSlug: project.slug },
                  })}
                />
              }
              onClick={() => props.onOpenChange(false)}
              data-testid="project-card-settings"
            >
              <Settings2 className="size-4" />
              {tr("project.menu.settings")}
            </Button>
          </div>
        ) : (
          <div className="pb-4" />
        )}
      </DialogContent>
    </Dialog>
  );
};

export interface FactProps {
  label: string;
  children: ReactNode;
}

/**
 * One row of the card's facts: its label, then its value.
 */
const Fact = (props: FactProps) => (
  <>
    <dt className="text-muted-foreground">{props.label}</dt>
    <dd className="min-w-0">{props.children}</dd>
  </>
);
