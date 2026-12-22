import { Badge, Button, useDialog } from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ExternalLink, GitPullRequest } from "lucide-react";
import { useState } from "react";

import type { AdminGitHubController } from "../../../../../api/controllers/AdminGitHubController.ts";
import type { CodeRepositoryController } from "../../../../../api/controllers/CodeRepositoryController.ts";
import type { ProjectGitHubController } from "../../../../../api/controllers/ProjectGitHubController.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { loreDocsUrl } from "../../../helpers/docsUrl.ts";
import { canInProject } from "../../../helpers/projectRank.ts";
import ProjectSettingsJobMergePolicy from "./ProjectSettingsJobMergePolicy.tsx";
import ProjectSettingsRepositoryConnectDialog from "./ProjectSettingsRepositoryConnectDialog.tsx";

/**
 * Settings > General's Repository card (#Q4362, #Q4972): the repository the
 * project is connected to, on any forge, or **Connect through an account**,
 * which picks a GitHub or GitLab code account the project holds, its own or
 * lent, then one of its repositories. It is the only way in since #Q5298:
 * GitHub's App is installed as an account (Settings > Accounts), never
 * straight onto the project.
 *
 * Without a GitHub App on the instance, an instance admin gets a link to
 * Admin > GitHub beside it. A connection GitHub ended (uninstalled,
 * suspended, repository removed) says so. How a job's pull request lands
 * stays GitHub's.
 */
const ProjectSettingsGitHubSection = () => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const api = useClient<ProjectGitHubController>();
  const admin = useClient<AdminGitHubController>();
  const code = useClient<CodeRepositoryController>();
  const dialog = useDialog();
  const projectId = project?.id;
  const canEdit = canInProject(project, "project:update");
  const [picking, setPicking] = useState(false);

  const status = useQuery(
    {
      key: ["project-github", projectId],
      handler: () =>
        api.getProjectGitHub({ params: { projectId: projectId! } }),
      enabled: projectId !== undefined,
    },
    [api, projectId],
  );

  const disconnect = useAction<[], void>(
    {
      handler: async () => {
        const name = status.data?.connection?.fullPath ?? "";
        const sure = await dialog.confirm({
          title: tr("project.github.disconnect.confirm", { args: [name] }),
          confirmLabel: tr("project.github.disconnect"),
          destructive: true,
        });
        if (!sure) return;
        await api.disconnectProjectGitHub({
          params: { projectId: projectId! },
        });
        await status.refetch();
      },
    },
    [api, projectId, status, dialog, tr],
  );

  const moveToLore = useAction<[], void>(
    {
      handler: async () => {
        const name = status.data?.connection?.fullPath ?? "";
        const sure = await dialog.confirm({
          title: tr("project.repository.moveToLore.confirm", { args: [name] }),
          confirmLabel: tr("project.repository.moveToLore"),
        });
        if (!sure) return;
        await code.moveCodeRepositoryToLore({
          params: { projectId: projectId! },
        });
        await status.refetch();
      },
    },
    [code, projectId, status, dialog, tr],
  );

  const reasonOf = (reason: string, name: string): string => {
    const args = { args: [name] };
    if (reason === "uninstalled") {
      return tr("project.github.reason.uninstalled", args);
    }
    if (reason === "suspended") {
      return tr("project.github.reason.suspended", args);
    }
    if (reason === "removed") return tr("project.github.reason.removed", args);
    return tr("project.github.reason.member", args);
  };

  if (!project || !status.data) return null;
  const { available, loreAvailable, connection } = status.data;
  const busy = disconnect.loading || moveToLore.loading;
  // The Lore repository is the project's own while Build is on (#Q5850):
  // never disconnected by hand, and an external one moves to it.
  const ownRepository = connection?.codeProvider === "lore" && loreAvailable;
  const onGitHub = connection?.codeProvider === "github";
  const onLore = connection?.codeProvider === "lore";
  // The guide follows the forge: a project on Lore Git, or on none yet, reads
  // nothing about GitHub (#Q6127). An instance with no GitHub App says so in
  // the card, so it keeps GitHub's.
  const onGitLab = connection?.codeProvider === "gitlab";
  const guide = onGitLab
    ? ({
        slug: "project-gitlab",
        label: tr("project.repository.guide.gitlab"),
      } as const)
    : onGitHub || (!available && !connection)
      ? ({ slug: "project-github", label: tr("project.github.guide") } as const)
      : ({
          slug: "build-repositories",
          label: tr("project.repository.guide"),
        } as const);
  const throughAccount = canEdit && (
    <Button
      type="button"
      variant="outlined"
      disabled={busy}
      onClick={() => setPicking(true)}
      data-testid="project-settings-repository-account"
    >
      {tr("project.repository.throughAccount")}
    </Button>
  );

  return (
    <SettingsSection
      id="github"
      title={tr("project.repository.title")}
      description={
        <a
          href={loreDocsUrl(guide.slug)}
          target="_blank"
          rel="noreferrer"
          className="text-primary underline-offset-2 hover:underline"
          data-testid="project-settings-repository-guide"
        >
          {guide.label}
        </a>
      }
    >
      <div data-testid="project-settings-github">
        {connection?.connected ? (
          <SettingsRow
            label={
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <a
                  href={connection.url}
                  {...(!onLore ? { target: "_blank", rel: "noreferrer" } : {})}
                  className="inline-flex min-w-0 items-center gap-1 underline"
                  data-testid="project-settings-github-repository"
                >
                  <GitPullRequest className="size-4 shrink-0" />
                  <span className="min-w-0 break-words">
                    {connection.fullPath}
                  </span>
                  {!onLore && <ExternalLink className="size-3 shrink-0" />}
                </a>
                <span data-testid="project-settings-repository-forge">
                  <Badge variant="tint">
                    {tr(
                      `accounts.provider.${connection.codeProvider}` as never,
                    )}
                  </Badge>
                </span>
              </span>
            }
            description={[
              tr("project.github.defaultBranch", {
                args: [connection.defaultBranch],
              }),
              connection.connectedBy?.name &&
                tr("project.github.connectedBy", {
                  args: [connection.connectedBy.name],
                }),
              ownRepository && tr("project.repository.onLore"),
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            {canEdit && !ownRepository && (
              <div className="flex flex-wrap items-center gap-2">
                {!onLore && loreAvailable && (
                  <Button
                    type="button"
                    variant="outlined"
                    loading={moveToLore.loading}
                    disabled={busy}
                    onClick={() => moveToLore.run()}
                    data-testid="project-settings-repository-move-to-lore"
                  >
                    {tr("project.repository.moveToLore")}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outlined"
                  intent="danger"
                  loading={disconnect.loading}
                  disabled={busy}
                  onClick={() => disconnect.run()}
                  data-testid="project-settings-github-disconnect"
                >
                  {tr("project.github.disconnect")}
                </Button>
              </div>
            )}
          </SettingsRow>
        ) : !available ? (
          <div data-testid="project-settings-github-unavailable">
            <SettingsRow label={tr("project.github.unavailable")}>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                {admin.getGitHubApp.can() && (
                  <a href="/admin/github" className="underline">
                    {tr("project.github.unavailable.admin")}
                  </a>
                )}
                {throughAccount}
              </div>
            </SettingsRow>
          </div>
        ) : (
          <SettingsRow
            label={
              connection?.disconnectReason ? (
                <span data-testid="project-settings-github-reason">
                  <Badge variant="tint" tone="warning">
                    {reasonOf(connection.disconnectReason, connection.fullName)}
                  </Badge>
                </span>
              ) : (
                tr("project.github.notConnected")
              )
            }
          >
            {throughAccount}
          </SettingsRow>
        )}
      </div>
      {/* Whether Lore lands on its own (#Q4690, #Q5781), once connected to GitHub or Lore Git. */}
      {connection?.connected && (onGitHub || onLore) && (
        <ProjectSettingsJobMergePolicy />
      )}
      {picking && (
        <ProjectSettingsRepositoryConnectDialog
          open={picking}
          onOpenChange={setPicking}
          projectId={project.id}
          loreAvailable={loreAvailable}
          onConnected={() => {
            void status.refetch();
          }}
        />
      )}
    </SettingsSection>
  );
};

export default ProjectSettingsGitHubSection;
