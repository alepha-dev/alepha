import { Badge, Button, Textarea, TimeAgo } from "@alepha/ui";
import { MarkdownView } from "@alepha/ui/markdown";
import { ProjectUserCard, useProjectUsers } from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { Check, MessageSquare, MessageSquareWarning } from "lucide-react";
import { useState } from "react";

import type { CodePullRequestController } from "../../../../../api/controllers/CodePullRequestController.ts";
import type { CodePullRequestComment } from "../../../../../api/schemas/codePullRequestCommentSchema.ts";
import type { CodePullRequestDetail } from "../../../../../api/schemas/codePullRequestDetailSchema.ts";
import type { CodePullRequestReview } from "../../../../../api/schemas/codePullRequestReviewSchema.ts";
import type { CodeReviewState } from "../../../../../api/schemas/codeReviewStateSchema.ts";

export interface CodePullRequestOverviewTabProps {
  projectId: number;
  repoSlug: string;
  pr: CodePullRequestDetail;
  canWrite: boolean;
  onUpdated: () => void;
}

type TimelineItem =
  | { kind: "comment"; createdAt: string; comment: CodePullRequestComment }
  | { kind: "review"; createdAt: string; review: CodePullRequestReview };

/**
 * Pull request Overview tab (#Q5445): Markdown description, unified
 * chronological timeline of general comments, outdated inline comments, and
 * review events, plus general comment and review submission forms.
 */
const CodePullRequestOverviewTab = (props: CodePullRequestOverviewTabProps) => {
  const { tr } = useI18n();
  const auth = useAuth();
  const prApi = useClient<CodePullRequestController>();
  const projectUsers = useProjectUsers();
  const userById = new Map(projectUsers.map((user) => [user.id, user]));
  const [commentBody, setCommentBody] = useState("");
  const [reviewBody, setReviewBody] = useState("");

  const isAuthor =
    auth.user?.id !== undefined && auth.user.id === props.pr.authorId;
  const isTerminal = props.pr.state === "merged" || props.pr.state === "closed";
  const verdictDisabled = isAuthor || isTerminal;

  const postComment = useAction<[], void>(
    {
      handler: async () => {
        const trimmed = commentBody.trim();
        if (!trimmed) return;
        await prApi.createCodePullRequestComment({
          params: {
            projectId: props.projectId,
            slug: props.repoSlug,
            number: props.pr.number,
          },
          body: { body: trimmed },
        });
        setCommentBody("");
        props.onUpdated();
      },
    },
    [
      prApi,
      props.projectId,
      props.repoSlug,
      props.pr.number,
      commentBody,
      props.onUpdated,
    ],
  );

  const submitReview = useAction<[state: CodeReviewState], void>(
    {
      handler: async (_ctx, state) => {
        await prApi.createCodePullRequestReview({
          params: {
            projectId: props.projectId,
            slug: props.repoSlug,
            number: props.pr.number,
          },
          body: {
            state,
            ...(reviewBody.trim() ? { body: reviewBody.trim() } : {}),
          },
        });
        setReviewBody("");
        props.onUpdated();
      },
    },
    [
      prApi,
      props.projectId,
      props.repoSlug,
      props.pr.number,
      reviewBody,
      props.onUpdated,
    ],
  );

  const isOutdatedInline = (comment: CodePullRequestComment) =>
    Boolean(comment.path) &&
    (comment.outdated === true ||
      (comment.commitSha !== undefined &&
        comment.commitSha !== props.pr.headSha));

  const timelineComments = props.pr.comments.filter(
    (comment) =>
      !comment.parentId && (!comment.path || isOutdatedInline(comment)),
  );
  const repliesByParent = new Map<string, CodePullRequestComment[]>();
  for (const comment of props.pr.comments) {
    if (!comment.parentId) continue;
    const list = repliesByParent.get(comment.parentId) ?? [];
    list.push(comment);
    repliesByParent.set(comment.parentId, list);
  }

  const timeline: TimelineItem[] = [
    ...timelineComments.map((comment): TimelineItem => ({
      kind: "comment",
      createdAt: comment.createdAt,
      comment,
    })),
    ...props.pr.reviews.map((review): TimelineItem => ({
      kind: "review",
      createdAt: review.createdAt,
      review,
    })),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  return (
    <div className="flex flex-col gap-4" data-testid="pr-overview-tab">
      <section className="bg-card rounded-md border p-4 text-sm">
        {props.pr.body?.trim() ? (
          <MarkdownView content={props.pr.body} />
        ) : (
          <p className="text-muted-foreground italic">
            {tr("code.pr.overview.noDescription")}
          </p>
        )}
      </section>

      {timeline.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {tr("code.pr.overview.timelineEmpty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="pr-timeline">
          {timeline.map((item) => {
            if (item.kind === "review") {
              const review = item.review;
              return (
                <li
                  key={`review-${review.id}`}
                  className="bg-card rounded-md border text-sm"
                  data-testid="pr-timeline-review"
                >
                  <div className="chrome flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
                    <ProjectUserCard
                      user={
                        review.authorId
                          ? userById.get(review.authorId)
                          : undefined
                      }
                      triggerClassName="font-medium hover:underline"
                      fallback={
                        <span className="font-medium">
                          {review.author?.name ||
                            review.author?.username ||
                            "—"}
                        </span>
                      }
                    >
                      {review.author?.name || review.author?.username || "—"}
                    </ProjectUserCard>
                    {review.state === "approved" && (
                      <Badge variant="tint" tone="success">
                        <Check className="size-3.5" aria-hidden />
                        {tr("code.pr.review.approved")}
                      </Badge>
                    )}
                    {review.state === "changes_requested" && (
                      <Badge variant="tint" tone="danger">
                        <MessageSquareWarning
                          className="size-3.5"
                          aria-hidden
                        />
                        {tr("code.pr.review.changesRequested")}
                      </Badge>
                    )}
                    {review.state === "commented" && (
                      <Badge variant="outline">
                        <MessageSquare className="size-3.5" aria-hidden />
                        {tr("code.pr.review.commented")}
                      </Badge>
                    )}
                    <span className="text-muted-foreground ml-auto">
                      <TimeAgo value={review.createdAt} />
                    </span>
                  </div>
                  {review.body && (
                    <div className="px-3 py-2">
                      <MarkdownView content={review.body} />
                    </div>
                  )}
                </li>
              );
            }

            const comment = item.comment;
            const outdated = isOutdatedInline(comment);
            const replies = repliesByParent.get(comment.id) ?? [];
            return (
              <li
                key={`comment-${comment.id}`}
                className="bg-card rounded-md border text-sm"
                data-testid="pr-timeline-comment"
              >
                <div className="chrome flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
                  <ProjectUserCard
                    user={
                      comment.authorId
                        ? userById.get(comment.authorId)
                        : undefined
                    }
                    triggerClassName="font-medium hover:underline"
                    fallback={
                      <span className="font-medium">
                        {comment.author?.name ||
                          comment.author?.username ||
                          "—"}
                      </span>
                    }
                  >
                    {comment.author?.name || comment.author?.username || "—"}
                  </ProjectUserCard>
                  {comment.path && comment.line != null && (
                    <span className="text-muted-foreground font-mono">
                      {tr("code.pr.comment.lineRef", {
                        args: [comment.path, String(comment.line)],
                      })}
                    </span>
                  )}
                  {outdated && (
                    <Badge
                      variant="tint"
                      tone="warning"
                      data-testid="pr-comment-outdated"
                    >
                      {tr("code.pr.comment.outdated")}
                    </Badge>
                  )}
                  {comment.resolvedAt && (
                    <Badge variant="tint" tone="success">
                      {tr("code.pr.comment.resolved")}
                    </Badge>
                  )}
                  <span className="text-muted-foreground ml-auto">
                    <TimeAgo value={comment.createdAt} />
                  </span>
                </div>
                <div className="px-3 py-2">
                  <MarkdownView content={comment.body} />
                </div>
                {replies.length > 0 && (
                  <div className="divide-border divide-y border-t">
                    {replies.map((reply) => (
                      <div key={reply.id} className="px-3 py-2 text-xs">
                        <div className="mb-1 flex items-center gap-2">
                          <ProjectUserCard
                            user={
                              reply.authorId
                                ? userById.get(reply.authorId)
                                : undefined
                            }
                            triggerClassName="font-medium hover:underline"
                            fallback={
                              <span className="font-medium">
                                {reply.author?.name ||
                                  reply.author?.username ||
                                  "—"}
                              </span>
                            }
                          >
                            {reply.author?.name ||
                              reply.author?.username ||
                              "—"}
                          </ProjectUserCard>
                          <span className="text-muted-foreground">
                            <TimeAgo value={reply.createdAt} />
                          </span>
                        </div>
                        <MarkdownView content={reply.body} />
                      </div>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {props.canWrite && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <section className="bg-card flex flex-col gap-3 rounded-md border p-4">
            <Textarea
              rows={3}
              value={commentBody}
              onChange={(event) => setCommentBody(event.target.value)}
              placeholder={tr("code.pr.overview.commentPlaceholder")}
              data-testid="pr-comment-input"
            />
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                disabled={!commentBody.trim()}
                loading={postComment.loading}
                data-testid="pr-comment-submit"
                onClick={() => void postComment.run()}
              >
                {tr("code.pr.overview.commentSubmit")}
              </Button>
            </div>
          </section>

          <section
            className="bg-card flex flex-col gap-3 rounded-md border p-4"
            data-testid="pr-review-form"
          >
            <h3 className="text-sm font-medium">
              {tr("code.pr.overview.reviewTitle")}
            </h3>
            <Textarea
              rows={2}
              value={reviewBody}
              onChange={(event) => setReviewBody(event.target.value)}
              placeholder={tr("code.pr.overview.reviewBodyPlaceholder")}
              data-testid="pr-review-body"
            />
            {isAuthor && (
              <p className="text-muted-foreground text-xs">
                {tr("code.pr.overview.selfReviewNote")}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outlined"
                size="sm"
                loading={submitReview.loading}
                data-testid="pr-review-comment"
                onClick={() => void submitReview.run("commented")}
              >
                {tr("code.pr.overview.reviewComment")}
              </Button>
              <Button
                type="button"
                variant="outlined"
                intent="danger"
                size="sm"
                disabled={verdictDisabled}
                loading={submitReview.loading}
                data-testid="pr-review-request-changes"
                onClick={() => void submitReview.run("changes_requested")}
              >
                {tr("code.pr.overview.reviewRequestChanges")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={verdictDisabled}
                loading={submitReview.loading}
                data-testid="pr-review-approve"
                onClick={() => void submitReview.run("approved")}
              >
                {tr("code.pr.overview.reviewApprove")}
              </Button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};

export default CodePullRequestOverviewTab;
