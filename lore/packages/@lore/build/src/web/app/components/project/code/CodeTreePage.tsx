import { cn, TimeAgo } from "@alepha/ui";
import { currentProjectAtom, type I18n } from "@lore/core/web";
import type { Infer } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { useClient, useInject, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { History } from "lucide-react";

import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import type { codeTreeSchema } from "../../../../../api/schemas/codeTreeSchema.ts";
import { codeHref } from "./codeHref.ts";
import CodeMarkdown from "./CodeMarkdown.tsx";
import CodeFilesToolbar from "./files/CodeFilesToolbar.tsx";
import FileIcon from "./icons/FileIcon.tsx";
import FolderIcon from "./icons/FolderIcon.tsx";
import { codeHeatColor } from "./parts/codeHeat.ts";
import CodeQuestChip from "./parts/CodeQuestChip.tsx";
import { commitSubject } from "./parts/commitSubject.ts";

export interface CodeTreePageProps {
  tree: Infer<typeof codeTreeSchema>;
}

/**
 * A directory at a revision (#Q4134): its entries, folders first, each with
 * the last commit that touched it, its quest and its age, and its README
 * under them.
 *
 * The last commits are read after the tree has drawn, in one request for
 * the whole directory: the tree is the backend's and immediate, the column
 * is the commit index's and may still be catching up.
 */
const CodeTreePage = (props: CodeTreePageProps) => {
  const { tr } = useI18n<I18n, "en">();
  const dt = useInject(DateTimeProvider);
  const [project] = useStore(currentProjectAtom);
  const api = useClient<CodeBrowserController>();
  const { tree } = props;
  const at = `${tree.revision.name}${tree.path ? `/${tree.path}` : ""}`;
  const { data: commits } = useQuery(
    {
      enabled: Boolean(project && tree.entries.length),
      key: ["code-tree-commits", project?.id, tree.revision.sha, tree.path],
      handler: async () => ({
        ...(await api.getCodeTreeCommits({
          params: { projectId: project!.id },
          body: { at, names: tree.entries.map((entry) => entry.name) },
        })),
        of: `${tree.revision.sha}/${tree.path}`,
      }),
      onError: () => {},
    },
    [project?.id, tree.revision.sha, tree.path],
  );
  if (!project) return null;
  const byName = new Map(
    commits?.of === `${tree.revision.sha}/${tree.path}`
      ? commits.entries.map((entry) => [entry.name, entry.commit])
      : [],
  );
  const revision = tree.revision.name;
  const now = dt.nowMillis();

  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid="code-tree">
      <CodeFilesToolbar
        projectSlug={project.slug}
        revision={revision}
        path={tree.path}
        folder
      >
        {commits?.indexing && (
          <span
            className="text-muted-foreground px-1 text-xs"
            data-testid="code-tree-indexing"
          >
            {tr("code.repo.indexing")}
          </span>
        )}
        <Link
          href={codeHref("commits", project.slug, revision, tree.path)}
          className="text-muted-foreground hover:text-foreground hover:bg-hover-weak flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px]"
          data-testid="code-tree-commits"
        >
          <History className="size-3.5" aria-hidden />
          {tr("code.file.history")}
        </Link>
      </CodeFilesToolbar>
      <div
        role="region"
        aria-label={tree.path || project.slug}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
        tabIndex={0}
        className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      >
        <ul>
          {tree.entries.map((entry) => {
            const commit = byName.get(entry.name);
            const [quest] = commit?.quests ?? [];
            const name = (
              <>
                {entry.type === "blob" ? (
                  <FileIcon path={entry.path} />
                ) : (
                  <FolderIcon name={entry.name} />
                )}
                <span className="truncate">{entry.name}</span>
              </>
            );
            const cell =
              "flex w-60 min-w-0 shrink-0 items-center gap-2 max-sm:w-auto max-sm:flex-1";
            return (
              <li
                key={entry.name}
                className="hover:bg-hover-weak relative flex h-9 items-center gap-3 border-b px-4 text-[13px]"
                data-testid="code-tree-entry"
              >
                {commit && (
                  <span
                    aria-hidden
                    className="absolute inset-y-0 start-0 w-[3px]"
                    style={{
                      background: codeHeatColor(commit.committedAt, now),
                    }}
                  />
                )}
                {entry.type === "commit" ? (
                  <span className={cell} title={entry.sha}>
                    {name}
                  </span>
                ) : (
                  <Link
                    href={codeHref(
                      entry.type === "tree" ? "tree" : "blob",
                      project.slug,
                      revision,
                      entry.path,
                    )}
                    // The whole row opens the entry.
                    className={cn(cell, "after:absolute after:inset-0")}
                  >
                    {name}
                  </Link>
                )}
                <span className="text-muted-foreground min-w-0 flex-1 truncate max-sm:hidden">
                  {commit && (
                    <Link
                      href={`/${project.slug}/code/commit/${commit.sha}`}
                      className="hover:text-foreground relative"
                    >
                      {commitSubject(commit.subject).text}
                    </Link>
                  )}
                </span>
                {quest && (
                  <CodeQuestChip
                    projectSlug={project.slug}
                    quest={quest}
                    className="relative max-lg:hidden"
                  />
                )}
                <span className="text-muted-foreground w-20 shrink-0 text-end text-xs whitespace-nowrap tabular-nums">
                  {commit && (
                    <TimeAgo compact value={commit.committedAt * 1000} />
                  )}
                </span>
              </li>
            );
          })}
        </ul>
        {tree.readme && (
          <section
            className="px-8 pt-6 pb-16 max-sm:px-4"
            data-testid="code-readme"
          >
            <h2 className="mb-4 flex items-center gap-2 text-[13px] font-medium">
              <FileIcon path={tree.readme.path} />
              {tree.readme.path.slice(tree.readme.path.lastIndexOf("/") + 1)}
            </h2>
            <div className="max-w-3xl">
              <CodeMarkdown
                text={tree.readme.text}
                path={tree.readme.path}
                projectId={project.id}
                projectSlug={project.slug}
                revision={revision}
                sha={tree.revision.sha}
              />
            </div>
          </section>
        )}
      </div>
    </div>
  );
};

export default CodeTreePage;
