import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import type { CodeDiffSide } from "../../../../../api/schemas/codeDiffSideSchema.ts";
import type { CodePullRequestComment } from "../../../../../api/schemas/codePullRequestCommentSchema.ts";
import type { CodePullRequestDetail } from "../../../../../api/schemas/codePullRequestDetailSchema.ts";
import CodeDiff from "./CodeDiff.tsx";
import CodePullRequestInlineComposer from "./CodePullRequestInlineComposer.tsx";
import CodePullRequestInlineThread from "./CodePullRequestInlineThread.tsx";

export interface CodePullRequestFilesTabProps {
  projectId: number;
  repoSlug: string;
  pr: CodePullRequestDetail;
  canWrite: boolean;
  onUpdated: () => void;
}

const parseAnchor = (
  anchor: string,
): { path: string; side: CodeDiffSide; line: number } | undefined => {
  const lastColon = anchor.lastIndexOf(":");
  if (lastColon <= 0) return undefined;
  const line = Number(anchor.slice(lastColon + 1));
  if (!Number.isInteger(line) || line < 1) return undefined;
  const beforeLine = anchor.slice(0, lastColon);
  const sideColon = beforeLine.lastIndexOf(":");
  if (sideColon <= 0) return undefined;
  const side = beforeLine.slice(sideColon + 1);
  if (side !== "old" && side !== "new") return undefined;
  const path = beforeLine.slice(0, sideColon);
  if (!path) return undefined;
  return { path, side, line };
};

/**
 * Pull request Files changed tab (#Q5445): unified diff via `CodeDiff` with
 * direct inline line-anchored comment threads, thread replies, resolve toggle,
 * outdated badge, and click-to-comment gutter trigger.
 */
const CodePullRequestFilesTab = (props: CodePullRequestFilesTabProps) => {
  const { tr } = useI18n();
  const codeApi = useClient<CodeBrowserController>();
  const [page, setPage] = useState(0);
  const [composingAnchor, setComposingAnchor] = useState<string | undefined>(
    undefined,
  );

  const compareQuery = useQuery(
    {
      key: [
        "code-pr-compare",
        props.projectId,
        props.repoSlug,
        props.pr.baseRef,
        props.pr.headSha,
      ],
      handler: () =>
        codeApi.getCodeCompare({
          params: { projectId: props.projectId, slug: props.repoSlug },
          query: { base: props.pr.baseRef, head: props.pr.headSha },
        }),
      onError: () => {},
    },
    [props.projectId, props.repoSlug, props.pr.baseRef, props.pr.headSha],
  );

  const fromSha = compareQuery.data?.mergeBase ?? compareQuery.data?.base.sha;
  const toSha = props.pr.headSha;

  const diffQuery = useQuery(
    {
      enabled: Boolean(fromSha),
      key: [
        "code-pr-diff",
        props.projectId,
        props.repoSlug,
        fromSha,
        toSha,
        page,
      ],
      handler: () =>
        codeApi.getCodeDiff({
          params: { projectId: props.projectId, slug: props.repoSlug },
          query: { from: fromSha, to: toSha, page },
        }),
    },
    [props.projectId, props.repoSlug, fromSha, toSha, page],
  );

  const threadsByAnchor = new Map<string, CodePullRequestComment[]>();
  const repliesByParent = new Map<string, CodePullRequestComment[]>();

  for (const comment of props.pr.comments) {
    if (comment.parentId) {
      const replies = repliesByParent.get(comment.parentId) ?? [];
      replies.push(comment);
      repliesByParent.set(comment.parentId, replies);
      continue;
    }
    if (comment.path && comment.side && comment.line != null) {
      const anchor = `${comment.path}:${comment.side}:${comment.line}`;
      const list = threadsByAnchor.get(anchor) ?? [];
      list.push(comment);
      threadsByAnchor.set(anchor, list);
    }
  }

  if (compareQuery.loading || diffQuery.loading) {
    return (
      <p className="text-muted-foreground text-sm">{tr("code.diff.loading")}</p>
    );
  }

  const diff = diffQuery.data;
  if (!diff || diff.files.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {tr("code.pr.files.empty")}
      </p>
    );
  }

  return (
    <div data-testid="pr-files-tab">
      <CodeDiff
        diff={diff}
        projectId={props.projectId}
        repoSlug={props.repoSlug}
        from={diff.from}
        to={diff.to}
        onPage={setPage}
        onAddComment={props.canWrite ? setComposingAnchor : undefined}
        renderLineAfter={(anchor) => {
          const threads = threadsByAnchor.get(anchor) ?? [];
          const isComposing = composingAnchor === anchor;
          const parsed = isComposing ? parseAnchor(anchor) : undefined;
          if (threads.length === 0 && !parsed) return null;
          return (
            <div className="flex flex-col">
              {threads.map((root) => (
                <CodePullRequestInlineThread
                  key={root.id}
                  projectId={props.projectId}
                  repoSlug={props.repoSlug}
                  prNumber={props.pr.number}
                  headSha={props.pr.headSha}
                  root={root}
                  replies={repliesByParent.get(root.id) ?? []}
                  canWrite={props.canWrite}
                  onUpdated={props.onUpdated}
                />
              ))}
              {parsed && (
                <CodePullRequestInlineComposer
                  projectId={props.projectId}
                  repoSlug={props.repoSlug}
                  prNumber={props.pr.number}
                  path={parsed.path}
                  side={parsed.side}
                  line={parsed.line}
                  onCancel={() => setComposingAnchor(undefined)}
                  onCreated={() => {
                    setComposingAnchor(undefined);
                    props.onUpdated();
                  }}
                />
              )}
            </div>
          );
        }}
      />
    </div>
  );
};

export default CodePullRequestFilesTab;
