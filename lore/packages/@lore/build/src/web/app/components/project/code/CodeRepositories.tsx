import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  TimeAgo,
} from "@alepha/ui";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import type { Infer } from "alepha";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { FolderGit2, Plus } from "lucide-react";
import { useState } from "react";

import type { gitRepositorySchema } from "../../../../../api/schemas/gitRepositorySchema.ts";
import CodeCloneBox from "./CodeCloneBox.tsx";
import CodeRepositoryCreateDialog from "./CodeRepositoryCreateDialog.tsx";

export interface CodeRepositoriesProps {
  repositories: Infer<typeof gitRepositorySchema>[];
}

/**
 * `/<project>/code` (#Q4133, #Q5629): the project's repositories, each with
 * its default branch's last commit and how to clone it, plus a browser Create
 * repository dialog for `code:admin`. A project with one repository never
 * shows this page: its loader opens the repository.
 */
const CodeRepositories = (props: CodeRepositoriesProps) => {
  const { tr } = useI18n();
  const router = useRouter();
  const [project] = useStore(currentProjectAtom);
  const [createOpen, setCreateOpen] = useState(false);

  if (!project) return null;

  const canAdmin = canInProject(project, "code:admin");

  const handleCreated = (repository: Infer<typeof gitRepositorySchema>) => {
    void router.push("codeRepoHome", {
      params: {
        projectSlug: project.slug,
        repoSlug: repository.slug,
      },
    });
  };

  if (props.repositories.length === 0) {
    return (
      <div className="p-6">
        <Empty data-testid="code-empty">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderGit2 />
            </EmptyMedia>
            <EmptyTitle>{tr("code.repos.empty.title")}</EmptyTitle>
            <EmptyDescription>
              {canAdmin
                ? tr("code.repos.empty.admin")
                : tr("code.repos.empty.member")}
            </EmptyDescription>
          </EmptyHeader>
          {canAdmin && (
            <Button
              type="button"
              onClick={() => setCreateOpen(true)}
              data-testid="code-create-repo-button"
            >
              <Plus className="size-4" />
              {tr("code.repos.create.button")}
            </Button>
          )}
          <code className="bg-muted rounded px-2 py-1 font-mono text-xs">
            lore code repo create {project.slug} --project {project.slug}
          </code>
        </Empty>
        {canAdmin && (
          <CodeRepositoryCreateDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            projectId={project.id}
            projectSlug={project.slug}
            defaultSlug={project.slug}
            onCreated={handleCreated}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-6" data-testid="code-repositories">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{tr("project.menu.code")}</h1>
        {canAdmin && (
          <Button
            type="button"
            size="sm"
            onClick={() => setCreateOpen(true)}
            data-testid="code-create-repo-button"
          >
            <Plus className="size-4" />
            {tr("code.repos.create.button")}
          </Button>
        )}
      </div>
      <ul className="divide-border flex flex-col divide-y rounded-md border">
        {props.repositories.map((repository) => (
          <li
            key={repository.id}
            className="flex flex-col gap-3 p-4 md:flex-row md:items-start md:justify-between"
          >
            <div className="flex min-w-0 flex-col gap-1">
              <Link
                href={`/${project.slug}/code/${repository.slug}`}
                className="text-base font-semibold hover:underline"
              >
                {repository.slug}
              </Link>
              <span className="text-muted-foreground text-xs">
                {repository.defaultBranch}
              </span>
              {repository.lastCommit ? (
                <span className="text-muted-foreground truncate text-sm">
                  {repository.lastCommit.subject} ·{" "}
                  {repository.lastCommit.authorName} ·{" "}
                  <TimeAgo value={repository.lastCommit.committedAt * 1000} />
                </span>
              ) : (
                <span className="text-muted-foreground text-sm">
                  {tr("code.repo.empty.title")}
                </span>
              )}
            </div>
            <div className="md:w-[28rem]">
              <CodeCloneBox
                projectSlug={project.slug}
                repoSlug={repository.slug}
                cloneUrl={repository.cloneUrl}
              />
            </div>
          </li>
        ))}
      </ul>
      {canAdmin && (
        <CodeRepositoryCreateDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          projectId={project.id}
          projectSlug={project.slug}
          onCreated={handleCreated}
        />
      )}
    </div>
  );
};

export default CodeRepositories;
