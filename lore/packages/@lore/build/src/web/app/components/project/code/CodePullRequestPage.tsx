import { Button, Input, Segmented, useDialog } from "@alepha/ui";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import {
  GitMerge,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Pencil,
  RotateCcw,
} from "lucide-react";
import { useState } from "react";

import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import type { CodePullRequestController } from "../../../../../api/controllers/CodePullRequestController.ts";
import type { CodePullRequestDetail } from "../../../../../api/schemas/codePullRequestDetailSchema.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import CodePullRequestChecksBadge from "./CodePullRequestChecksBadge.tsx";
import CodePullRequestFilesTab from "./CodePullRequestFilesTab.tsx";
import CodePullRequestMergeDialog from "./CodePullRequestMergeDialog.tsx";
import CodePullRequestOverviewTab from "./CodePullRequestOverviewTab.tsx";
import CodePullRequestRail from "./CodePullRequestRail.tsx";
import CodePullRequestReviewBadge from "./CodePullRequestReviewBadge.tsx";
import CodePullRequestStateBadge from "./CodePullRequestStateBadge.tsx";
import CodeQuestChips from "./CodeQuestChips.tsx";

type PullRequestTab = "overview" | "commits" | "files";

export interface CodePullRequestPageProps {
  pullRequest: CodePullRequestDetail;
  initialTab?: PullRequestTab;
}

/**
 * `/<project>/code/<repo>/pulls/:number` (#Q5445): pull request detail view
 * with editable title, Draft/Ready, Close/Reopen, FF/Squash merge dialog,
 * Overview/Commits/Files changed tabs, and agent-native sidebar rail.
 */
const CodePullRequestPage = (props: CodePullRequestPageProps) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const prApi = useClient<CodePullRequestController>();
  const codeApi = useClient<CodeBrowserController>();
  const [project] = useStore(currentProjectAtom);
  const [repoDetail] = useStore(currentCodeRepoAtom);
  const [tab, setTab] = useState<PullRequestTab>(
    props.initialTab ?? "overview",
  );
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(props.pullRequest.title);
  const [mergeOpen, setMergeOpen] = useState(false);

  const slug = repoDetail?.repository.slug ?? props.pullRequest.repositorySlug;
  const projectId = project?.id ?? props.pullRequest.projectId;

  const prQuery = useQuery(
    {
      key: ["code-pull-request", projectId, slug, props.pullRequest.number],
      handler: () =>
        prApi.getCodePullRequest({
          params: { projectId, slug, number: props.pullRequest.number },
        }),
    },
    [projectId, slug, props.pullRequest.number],
  );

  const pr = prQuery.data ?? props.pullRequest;

  const commitsQuery = useQuery(
    {
      enabled: tab === "commits",
      key: ["code-pr-compare", projectId, slug, pr.baseRef, pr.headSha],
      handler: () =>
        codeApi.getCodeCompare({
          params: { projectId, slug },
          query: { base: pr.baseRef, head: pr.headSha },
        }),
      onError: () => {},
    },
    [tab, projectId, slug, pr.baseRef, pr.headSha],
  );

  const refresh = () => {
    void prQuery.refetch();
  };

  const saveTitle = useAction<[], void>(
    {
      handler: async () => {
        const next = titleDraft.trim();
        if (!next) return;
        await prApi.updateCodePullRequest({
          params: { projectId, slug, number: pr.number },
          body: { title: next },
        });
        setEditingTitle(false);
        await prQuery.refetch();
      },
    },
    [prApi, projectId, slug, pr.number, titleDraft, prQuery],
  );

  const toggleReady = useAction<[draft: boolean], void>(
    {
      handler: async (_ctx, draft) => {
        await prApi.setCodePullRequestReady({
          params: { projectId, slug, number: pr.number },
          body: { draft },
        });
        await prQuery.refetch();
      },
    },
    [prApi, projectId, slug, pr.number, prQuery],
  );

  const toggleClose = useAction<[reopen: boolean], void>(
    {
      handler: async (_ctx, reopen) => {
        if (!reopen) {
          const ok = await dialog.confirm({
            title: tr("code.pr.action.closeConfirm", {
              args: [String(pr.number)],
            }),
            confirmLabel: tr("code.pr.action.close"),
            destructive: true,
          });
          if (!ok) return;
        }
        await prApi.closeCodePullRequest({
          params: { projectId, slug, number: pr.number },
          body: { reopen },
        });
        await prQuery.refetch();
      },
    },
    [prApi, dialog, projectId, slug, pr.number, prQuery, tr],
  );

  if (!project || !repoDetail) return null;

  const canWrite = canInProject(project, "code:write");
  const isOpen = pr.state === "open";
  const isDraft = pr.state === "draft";
  const isClosed = pr.state === "closed";

  return (
    <div className="flex flex-col gap-4 p-4" data-testid="code-pull-request">
      <header className="flex flex-col gap-3 border-b pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            {editingTitle ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={titleDraft}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  className="max-w-xl"
                  data-testid="pr-title-input"
                />
                <Button
                  type="button"
                  size="sm"
                  loading={saveTitle.loading}
                  onClick={() => void saveTitle.run()}
                  data-testid="pr-title-save"
                >
                  {tr("code.pr.action.save")}
                </Button>
                <Button
                  type="button"
                  variant="minimal"
                  size="sm"
                  onClick={() => {
                    setEditingTitle(false);
                    setTitleDraft(pr.title);
                  }}
                >
                  {tr("code.pr.action.cancel")}
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  className="text-lg font-semibold"
                  data-testid="pr-detail-title"
                >
                  {pr.title}{" "}
                  <span className="text-muted-foreground font-mono font-normal">
                    #{pr.number}
                  </span>
                </h2>
                {canWrite && (
                  <Button
                    type="button"
                    variant="minimal"
                    size="icon"
                    aria-label={tr("code.pr.action.editTitle")}
                    onClick={() => {
                      setTitleDraft(pr.title);
                      setEditingTitle(true);
                    }}
                  >
                    <Pencil className="size-4" />
                  </Button>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <CodePullRequestStateBadge state={pr.state} />
              <CodePullRequestChecksBadge checks={pr.checks} />
              <CodePullRequestReviewBadge review={pr.review} />
              <span className="text-muted-foreground font-mono">
                {pr.headRef} → {pr.baseRef}
              </span>
            </div>
          </div>

          {canWrite && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {isDraft && (
                <Button
                  type="button"
                  variant="outlined"
                  size="sm"
                  loading={toggleReady.loading}
                  data-testid="pr-action-ready"
                  onClick={() => void toggleReady.run(false)}
                >
                  {tr("code.pr.action.ready")}
                </Button>
              )}
              {isOpen && (
                <Button
                  type="button"
                  variant="outlined"
                  size="sm"
                  loading={toggleReady.loading}
                  data-testid="pr-action-draft"
                  onClick={() => void toggleReady.run(true)}
                >
                  <GitPullRequestDraft className="size-4" />
                  {tr("code.pr.action.convertDraft")}
                </Button>
              )}
              {(isOpen || isDraft) && (
                <Button
                  type="button"
                  variant="outlined"
                  intent="danger"
                  size="sm"
                  loading={toggleClose.loading}
                  data-testid="pr-action-close"
                  onClick={() => void toggleClose.run(false)}
                >
                  <GitPullRequestClosed className="size-4" />
                  {tr("code.pr.action.close")}
                </Button>
              )}
              {isClosed && (
                <Button
                  type="button"
                  variant="outlined"
                  size="sm"
                  loading={toggleClose.loading}
                  data-testid="pr-action-reopen"
                  onClick={() => void toggleClose.run(true)}
                >
                  <RotateCcw className="size-4" />
                  {tr("code.pr.action.reopen")}
                </Button>
              )}
              {isOpen && (
                <Button
                  type="button"
                  size="sm"
                  data-testid="pr-action-merge"
                  onClick={() => setMergeOpen(true)}
                >
                  <GitMerge className="size-4" />
                  {tr("code.pr.action.merge")}
                </Button>
              )}
            </div>
          )}
        </div>

        <div>
          <Segmented
            value={tab}
            onChange={(value) => setTab(value as PullRequestTab)}
            options={[
              { value: "overview", label: tr("code.pr.tab.overview") },
              { value: "commits", label: tr("code.pr.tab.commits") },
              { value: "files", label: tr("code.pr.tab.files") },
            ]}
          />
        </div>
      </header>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0">
          {tab === "overview" && (
            <CodePullRequestOverviewTab
              projectId={projectId}
              repoSlug={slug}
              pr={pr}
              canWrite={canWrite}
              onUpdated={refresh}
            />
          )}

          {tab === "commits" && (
            <div data-testid="pr-commits-tab">
              {(commitsQuery.data?.commits ?? []).length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {tr("code.pr.commits.empty")}
                </p>
              ) : (
                <ul className="bg-card divide-border divide-y rounded-md border text-sm">
                  {(commitsQuery.data?.commits ?? []).map((commit) => (
                    <li
                      key={commit.sha}
                      className="flex items-center gap-3 px-3 py-2"
                    >
                      <Link
                        href={`/${project.slug}/code/${slug}/commit/${commit.sha}`}
                        className="min-w-0 grow truncate hover:underline"
                      >
                        {commit.subject}
                      </Link>
                      <CodeQuestChips
                        projectSlug={project.slug}
                        quests={commit.quests}
                      />
                      <code className="text-muted-foreground font-mono text-xs">
                        {commit.sha.slice(0, 7)}
                      </code>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {tab === "files" && (
            <CodePullRequestFilesTab
              projectId={projectId}
              repoSlug={slug}
              pr={pr}
              canWrite={canWrite}
              onUpdated={refresh}
            />
          )}
        </div>

        <CodePullRequestRail pr={pr} onUpdated={refresh} />
      </div>

      {canWrite && isOpen && (
        <CodePullRequestMergeDialog
          open={mergeOpen}
          onOpenChange={setMergeOpen}
          projectId={projectId}
          repoSlug={slug}
          pr={pr}
          onMerged={refresh}
        />
      )}
    </div>
  );
};

export default CodePullRequestPage;
