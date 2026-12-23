import { Button } from "@alepha/ui";
import {
  DiscussionAttachments,
  DiscussionComment,
  expandCommentReferences,
  LoreViewer,
  type ProjectUser,
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Send, Trash2 } from "lucide-react";

import type { ProjectErrorThreadEntry } from "../../../../../api/schemas/projectErrorThreadEntrySchema.ts";

export interface ProjectErrorThreadCommentProps {
  entry: ProjectErrorThreadEntry;
  projectId: number;
  projectSlug: string;
  errorId: number;
  /**
   * Resolved project member for non-system comments (#Q5616).
   */
  user?: ProjectUser;
  /**
   * The project's member handles, for the `@name` links in a body.
   */
  members: string[];
  /**
   * The reader, who reports every comment but their own.
   */
  me?: string;
  /**
   * Set on the viewer's own comment: nobody removes another member's words
   * here.
   */
  onDelete?: () => void;
  /**
   * Forward the error to a new quest carrying this comment (#Q4471). Set on
   * an agent's comment, for a member who may forward, while the error is
   * not forwarded yet.
   */
  onForward?: () => void;
  busy: boolean;
  /**
   * This comment's forward is running: its button spins.
   */
  forwarding?: boolean;
  /**
   * This comment's delete is running: its button spins.
   */
  deleting?: boolean;
}

/**
 * One comment of an error's thread: the shared `DiscussionComment` card,
 * with the body rendered as Markdown and the agent mark when a machine
 * wrote it.
 *
 * ⚠️ The body is the member's or the agent's own markdown, which is why it
 * may be rendered. The error's own text never reaches this component.
 */
const ProjectErrorThreadComment = (props: ProjectErrorThreadCommentProps) => {
  const { tr } = useI18n();
  const { entry } = props;
  const isSystem = entry.source?.kind === "system";
  return (
    <DiscussionComment
      testId="error-thread-comment"
      // System comments are authored by Lore itself; otherwise a deleted
      // member account falls back to the tombstone label.
      author={
        isSystem
          ? "Lore"
          : entry.userName || tr("quest.discussion.author.unknown")
      }
      user={isSystem ? undefined : props.user}
      // Over MCP and the CLI the account is the key's owner: without this
      // mark an agent's finding reads as that member's own words.
      agent={
        entry.source && !isSystem
          ? { title: entry.source.client ?? undefined }
          : undefined
      }
      bot={entry.bot}
      at={entry.at}
      edited={!!entry.editedAt}
      reportId={
        !isSystem && (entry.userId !== props.me || !!entry.source)
          ? entry.id
          : undefined
      }
      actions={
        (props.onForward || props.onDelete) && (
          <>
            {props.onForward && (
              <Button
                type="button"
                variant="minimal"
                size="sm"
                className="h-7 shrink-0 gap-1.5 px-2 text-xs"
                data-testid="error-thread-comment-forward"
                disabled={props.busy}
                loading={props.forwarding}
                onClick={props.onForward}
              >
                <Send className="size-3.5" />
                {tr("errors.thread.forwardFinding")}
              </Button>
            )}
            {props.onDelete && (
              <Button
                type="button"
                variant="minimal"
                size="sm"
                className="h-7 w-7 shrink-0 p-0"
                aria-label={tr("errors.thread.delete")}
                data-testid="error-thread-comment-delete"
                disabled={props.busy}
                loading={props.deleting}
                onClick={props.onDelete}
              >
                <Trash2 className="size-3.5" />
              </Button>
            )}
          </>
        )
      }
      footer={<DiscussionAttachments items={entry.attachmentUrls ?? []} />}
    >
      {entry.body?.trim() && (
        <LoreViewer
          className="[&>:first-child]:mt-0 [&>:last-child]:mb-0"
          element={{
            kind: "error",
            projectId: props.projectId,
            projectSlug: props.projectSlug,
            id: props.errorId,
          }}
          content={expandCommentReferences(entry.body, {
            projectSlug: props.projectSlug,
            members: props.members.map((name) => ({ name })),
          })}
        />
      )}
    </DiscussionComment>
  );
};

export default ProjectErrorThreadComment;
