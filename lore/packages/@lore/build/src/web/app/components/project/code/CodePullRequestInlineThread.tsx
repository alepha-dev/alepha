import { Badge, Button, Textarea, TimeAgo } from "@alepha/ui";
import { MarkdownView } from "@alepha/ui/markdown";
import { ProjectUserCard, useProjectUsers } from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { CheckCircle2, RotateCcw } from "lucide-react";
import { useState } from "react";

import type { CodePullRequestController } from "../../../../../api/controllers/CodePullRequestController.ts";
import type { CodePullRequestComment } from "../../../../../api/schemas/codePullRequestCommentSchema.ts";

export interface CodePullRequestInlineThreadProps {
  projectId: number;
  repoSlug: string;
  prNumber: number;
  headSha: string;
  root: CodePullRequestComment;
  replies: CodePullRequestComment[];
  canWrite: boolean;
  onUpdated: () => void;
}

/**
 * One inline diff comment thread (#Q5445): root comment with optional
 * "Outdated" and "Resolved" badges, chronological replies, inline reply
 * composer, and root resolve/unresolve toggle.
 */
const CodePullRequestInlineThread = (
  props: CodePullRequestInlineThreadProps,
) => {
  const { tr } = useI18n();
  const prApi = useClient<CodePullRequestController>();
  const projectUsers = useProjectUsers();
  const userById = new Map(projectUsers.map((user) => [user.id, user]));
  const [replyBody, setReplyBody] = useState("");
  const [replying, setReplying] = useState(false);

  const isOutdated =
    props.root.outdated === true ||
    (props.root.commitSha !== undefined &&
      props.root.commitSha !== props.headSha);
  const isResolved = Boolean(props.root.resolvedAt);

  const postReply = useAction<[], void>(
    {
      handler: async () => {
        const body = replyBody.trim();
        if (!body) return;
        await prApi.createCodePullRequestComment({
          params: {
            projectId: props.projectId,
            slug: props.repoSlug,
            number: props.prNumber,
          },
          body: {
            body,
            parentId: props.root.id,
          },
        });
        setReplyBody("");
        setReplying(false);
        props.onUpdated();
      },
    },
    [
      prApi,
      props.projectId,
      props.repoSlug,
      props.prNumber,
      props.root.id,
      replyBody,
      props.onUpdated,
    ],
  );

  const toggleResolve = useAction<[], void>(
    {
      handler: async () => {
        await prApi.resolveCodePullRequestComment({
          params: {
            projectId: props.projectId,
            slug: props.repoSlug,
            number: props.prNumber,
            commentId: props.root.id,
          },
          body: { resolved: !isResolved },
        });
        props.onUpdated();
      },
    },
    [
      prApi,
      props.projectId,
      props.repoSlug,
      props.prNumber,
      props.root.id,
      isResolved,
      props.onUpdated,
    ],
  );

  return (
    <div
      className="bg-card text-foreground mx-3 my-2 rounded-md border font-sans text-sm"
      data-testid="pr-inline-thread"
      data-resolved={isResolved ? "true" : "false"}
    >
      <div className="chrome flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <ProjectUserCard
            user={
              props.root.authorId
                ? userById.get(props.root.authorId)
                : undefined
            }
            triggerClassName="font-medium hover:underline"
            fallback={
              <span className="font-medium">
                {props.root.author?.name || props.root.author?.username || "—"}
              </span>
            }
          >
            {props.root.author?.name || props.root.author?.username || "—"}
          </ProjectUserCard>
          <span className="text-muted-foreground">
            <TimeAgo value={props.root.createdAt} />
          </span>
          {isOutdated && (
            <Badge
              variant="tint"
              tone="warning"
              data-testid="pr-comment-outdated"
            >
              {tr("code.pr.comment.outdated")}
            </Badge>
          )}
          {isResolved && (
            <Badge
              variant="tint"
              tone="success"
              data-testid="pr-comment-resolved"
            >
              {tr("code.pr.comment.resolved")}
            </Badge>
          )}
        </div>
        {props.canWrite && (
          <Button
            type="button"
            variant="minimal"
            size="sm"
            loading={toggleResolve.loading}
            data-testid="pr-thread-resolve"
            onClick={() => void toggleResolve.run()}
          >
            {isResolved ? (
              <>
                <RotateCcw className="size-3.5" />
                {tr("code.pr.comment.unresolve")}
              </>
            ) : (
              <>
                <CheckCircle2 className="size-3.5" />
                {tr("code.pr.comment.resolve")}
              </>
            )}
          </Button>
        )}
      </div>
      <div className="divide-border divide-y">
        <div className="px-3 py-2">
          <MarkdownView content={props.root.body} />
        </div>
        {props.replies.map((reply) => (
          <div
            key={reply.id}
            className="flex flex-col gap-1 px-3 py-2"
            data-testid="pr-inline-reply"
          >
            <div className="flex items-center gap-2 text-xs">
              <ProjectUserCard
                user={reply.authorId ? userById.get(reply.authorId) : undefined}
                triggerClassName="font-medium hover:underline"
                fallback={
                  <span className="font-medium">
                    {reply.author?.name || reply.author?.username || "—"}
                  </span>
                }
              >
                {reply.author?.name || reply.author?.username || "—"}
              </ProjectUserCard>
              <span className="text-muted-foreground">
                <TimeAgo value={reply.createdAt} />
              </span>
            </div>
            <MarkdownView content={reply.body} />
          </div>
        ))}
      </div>
      {props.canWrite && (
        <div className="chrome border-t px-3 py-2">
          {replying ? (
            <div className="flex flex-col gap-2">
              <Textarea
                rows={2}
                value={replyBody}
                onChange={(event) => setReplyBody(event.target.value)}
                placeholder={tr("code.pr.comment.replyPlaceholder")}
                data-testid="pr-inline-reply-input"
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="minimal"
                  size="sm"
                  onClick={() => {
                    setReplying(false);
                    setReplyBody("");
                  }}
                >
                  {tr("code.pr.action.cancel")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!replyBody.trim()}
                  loading={postReply.loading}
                  data-testid="pr-inline-reply-submit"
                  onClick={() => void postReply.run()}
                >
                  {tr("code.pr.comment.reply")}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              type="button"
              variant="outlined"
              size="sm"
              data-testid="pr-inline-reply-open"
              onClick={() => setReplying(true)}
            >
              {tr("code.pr.comment.reply")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

export default CodePullRequestInlineThread;
