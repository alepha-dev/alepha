import { PlateLayout, type PlateTab } from "@alepha/ui/shell";
import { currentProjectAtom, type I18n } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { NestedView, useRouterState } from "alepha/react/router";

import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import { CODE_REPO_TABS } from "./codeRepoTabs.ts";
import CodeFilesWorkspace from "./files/CodeFilesWorkspace.tsx";
import CodeClone from "./shell/CodeClone.tsx";
import CodeGoToFile from "./shell/CodeGoToFile.tsx";

/**
 * A repository's shell (#Q4133): the tabs the code pages mount under, each
 * with its count, Go to file and Clone at their end, and a note while the
 * commit index is still catching up with the default branch.
 */
const CodeRepoLayout = () => {
  const { tr } = useI18n<I18n, "en">();
  const state = useRouterState();
  const [project] = useStore(currentProjectAtom);
  const [detail] = useStore(currentCodeRepoAtom);
  if (!project || !detail) return null;

  const active = state.name ?? "";
  const visibleTabs = CODE_REPO_TABS.filter(
    (tab) =>
      (tab.key !== "pulls" || project.repositoryProvider !== "lore") &&
      (tab.key !== "dependencies" || detail.dependencies !== undefined),
  );
  // Nothing pushed yet: no tab claims a zero.
  const counts: Record<string, number | undefined> = detail.head
    ? {
        files: detail.counts?.files,
        commits: detail.counts?.commits,
        branches: detail.branches.length,
        tags: detail.tags.length,
        // Only what asks for work: none behind shows no number.
        dependencies: detail.dependencies?.behind || undefined,
      }
    : {};
  const tabs: PlateTab[] = visibleTabs.map((tab) => ({
    key: tab.key,
    label: tr(tab.labelKey),
    icon: tab.icon,
    count: counts[tab.key],
    href: tab.href(project.slug, detail.repository.defaultBranch),
  }));
  const activeTab =
    visibleTabs.find((tab) => tab.routes.includes(active))?.key ?? "files";

  // The tree and the file beside it scroll on their own.
  const files = activeTab === "files" && detail.head !== undefined;

  return (
    <PlateLayout
      tabsVariant="pill"
      scroll={!files && !SELF_SCROLLING.has(active)}
      tabsTestId="code-repo-tabs"
      tabs={tabs}
      active={activeTab}
      tabsActions={
        <>
          {detail.indexing && (
            <span
              className="text-muted-foreground text-xs max-md:hidden"
              data-testid="code-indexing"
            >
              {tr("code.repo.indexing")}
            </span>
          )}
          {detail.head && (
            <>
              <CodeGoToFile
                projectId={project.id}
                projectSlug={project.slug}
                branch={detail.repository.defaultBranch}
              />
              <CodeClone
                projectId={project.id}
                projectSlug={project.slug}
                cloneUrl={detail.repository.cloneUrl}
                branch={detail.repository.defaultBranch}
              />
            </>
          )}
        </>
      }
    >
      {files ? (
        <CodeFilesWorkspace>
          <NestedView />
        </CodeFilesWorkspace>
      ) : (
        <NestedView />
      )}
    </PlateLayout>
  );
};

export default CodeRepoLayout;

/**
 * The pages that scroll under a toolbar of their own.
 */
const SELF_SCROLLING = new Set([
  "codeRepoCommits",
  "codeRepoCommit",
  "codeRepoCompare",
  "codeRepoBranches",
  "codeRepoTags",
  "codeRepoDependencies",
]);
