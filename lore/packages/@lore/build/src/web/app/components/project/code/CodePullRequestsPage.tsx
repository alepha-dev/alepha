import {
  Badge,
  Button,
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Segmented,
  TimeAgo,
} from "@alepha/ui";
import type { PullRequestController } from "@lore/core/api";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { GitPullRequest, MessageSquare } from "lucide-react";
import { useState } from "react";

import type { CodePullRequestController } from "../../../../../api/controllers/CodePullRequestController.ts";
import type { CodePullRequestState } from "../../../../../api/schemas/codePullRequestStateSchema.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import CodePullRequestChecksBadge from "./CodePullRequestChecksBadge.tsx";
import CodePullRequestCreateSheet from "./CodePullRequestCreateSheet.tsx";
import CodePullRequestReviewBadge from "./CodePullRequestReviewBadge.tsx";
import CodePullRequestStateBadge from "./CodePullRequestStateBadge.tsx";

type PullRequestFilter = CodePullRequestState | "all";

export interface CodePullRequestsPageProps {
  initialState?: PullRequestFilter;
  openCreate?: boolean;
  initialBase?: string;
  initialHead?: string;
}

/**
 * `/<project>/code/<repo>/pulls` (#Q5445): pull request list with status
 * filter presets, author, checks and review badges, linked `#Q`/`#E` pills,
 * and New pull request sheet.
 */
const CodePullRequestsPage = (props: CodePullRequestsPageProps) => {
  const { tr } = useI18n();
  const router = useRouter();
  const prApi = useClient<CodePullRequestController>();
  const corePrApi = useClient<PullRequestController>();
  const [project] = useStore(currentProjectAtom);
  const [detail] = useStore(currentCodeRepoAtom);
  const [filter, setFilter] = useState<PullRequestFilter>(
    props.initialState ?? "open",
  );
  const [creating, setCreating] = useState(Boolean(props.openCreate));

  const slug = detail?.repository.slug ?? "";

  const listQuery = useQuery(
    {
      enabled: Boolean(project && detail),
      key: ["code-pull-requests", project?.id, slug, filter],
      handler: () =>
        prApi.listCodePullRequests({
          params: { projectId: project!.id, slug },
          query: { state: filter },
        }),
    },
    [project?.id, slug, filter],
  );

  const items = listQuery.data?.pullRequests ?? [];
  const urlsKey = items.map((pr) => pr.url).join(" ");

  const carriersQuery = useQuery(
    {
      enabled: Boolean(project && items.length > 0),
      key: ["code-pull-request-carriers", project?.id, urlsKey],
      handler: () =>
        corePrApi.getPullRequestCarriers({
          params: { projectId: project!.id },
          body: { urls: items.slice(0, 50).map((pr) => pr.url) },
        }),
      onError: () => {},
    },
    [project?.id, urlsKey],
  );

  if (!project || !detail) return null;

  const canWrite = canInProject(project, "code:write");
  const carriersByUrl = new Map(
    (carriersQuery.data?.items ?? []).map((item) => [item.url, item]),
  );

  return (
    <div className="flex flex-col gap-4 p-4" data-testid="code-pull-requests">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={filter}
          onChange={(value) => setFilter(value as PullRequestFilter)}
          options={[
            { value: "open", label: tr("code.pr.list.filter.open") },
            { value: "draft", label: tr("code.pr.list.filter.draft") },
            { value: "merged", label: tr("code.pr.list.filter.merged") },
            { value: "closed", label: tr("code.pr.list.filter.closed") },
            { value: "all", label: tr("code.pr.list.filter.all") },
          ]}
        />
        {canWrite && (
          <Button
            size="sm"
            data-testid="pr-list-new"
            onClick={() => setCreating(true)}
          >
            <GitPullRequest className="size-4" />
            {tr("code.pr.list.new")}
          </Button>
        )}
      </div>

      {items.length === 0 && !listQuery.loading ? (
        <div className="bg-card rounded-md border" data-testid="pr-list-empty">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <GitPullRequest />
              </EmptyMedia>
              <EmptyTitle>{tr("code.pr.list.empty")}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <ul
          className="bg-card divide-border divide-y rounded-md border text-sm"
          data-testid="pr-list"
        >
          {items.map((pr) => {
            const linked = carriersByUrl.get(pr.url);
            return (
              <li
                key={pr.id}
                className="hover:bg-hover flex flex-wrap items-start justify-between gap-3 px-4 py-3 transition-colors"
                data-testid="pr-list-row"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <CodePullRequestStateBadge state={pr.state} />
                    <Link
                      href={`/${project.slug}/code/${slug}/pulls/${pr.number}`}
                      className="min-w-0 truncate font-medium hover:underline"
                      data-testid={`pr-row-link-${pr.number}`}
                    >
                      {pr.title}
                    </Link>
                    <span className="text-muted-foreground font-mono text-xs">
                      #{pr.number}
                    </span>
                    {linked?.quests.map((quest) => (
                      <Link
                        key={`q-${quest.number}`}
                        href={`/${project.slug}/quests/${quest.number}`}
                        title={quest.title}
                      >
                        <Badge variant="outline" className="font-mono text-xs">
                          #Q{quest.number}
                        </Badge>
                      </Link>
                    ))}
                    {linked?.epics.map((epic) => (
                      <Link
                        key={`e-${epic.number}`}
                        href={`/${project.slug}/epics/${epic.number}`}
                        title={epic.title}
                      >
                        <Badge variant="outline" className="font-mono text-xs">
                          #E{epic.number}
                        </Badge>
                      </Link>
                    ))}
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono">
                      {pr.headRef} → {pr.baseRef}
                    </span>
                    {(pr.author?.name || pr.author?.username) && (
                      <span>
                        {tr("code.pr.list.by", {
                          args: [pr.author.name || pr.author.username || ""],
                        })}
                      </span>
                    )}
                    <TimeAgo value={pr.updatedAt} />
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <CodePullRequestChecksBadge checks={pr.checks} />
                  <CodePullRequestReviewBadge review={pr.review} />
                  {pr.commentCount > 0 && (
                    <span
                      className="text-muted-foreground inline-flex items-center gap-1 text-xs"
                      aria-label={tr("code.pr.list.comments", {
                        args: [String(pr.commentCount)],
                      })}
                    >
                      <MessageSquare className="size-3.5" aria-hidden />
                      {pr.commentCount}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {canWrite && (
        <CodePullRequestCreateSheet
          open={creating}
          onOpenChange={setCreating}
          projectId={project.id}
          repoSlug={slug}
          defaultBranch={detail.repository.defaultBranch}
          initialBase={props.initialBase}
          initialHead={props.initialHead}
          onCreated={(created) => {
            void router.push(
              `/${project.slug}/code/${slug}/pulls/${created.number}`,
            );
          }}
        />
      )}
    </div>
  );
};

export default CodePullRequestsPage;
