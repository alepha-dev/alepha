import { useDialog, useIsMobile } from "@alepha/ui";
import {
  currentProjectAtom,
  DiscussionAttachments,
  type DiscussionAttachment,
  DiscussionComposer,
} from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import { useAction, useClient, useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useRef, useState } from "react";

import type { QuestAttachmentController } from "../../../../../api/controllers/QuestAttachmentController.ts";
import type { QuestCommentController } from "../../../../../api/controllers/QuestCommentController.ts";
import type { QuestCommentResource } from "../../../../../api/schemas/questCommentResourceSchema.ts";
import { QUEST_NEEDS_ANSWER_TAG } from "../../../../../api/schemas/questPresets.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";

export interface QuestDiscussionComposerProps {
  quest: QuestResource;
  /**
   * The handles the `@` picker offers, already through `displayName`.
   *
   * Passed in rather than fetched here: the Discussion holds this list to
   * name each comment's author, so the composer costs no request of its own.
   */
  members: string[];
  onPosted: (comment: QuestCommentResource) => void;
  /**
   * Called when the draft goes from empty to written and back: the quest
   * page holds its refresh while a comment is being typed (#Q3860).
   */
  onDraftChange?: (drafting: boolean) => void;
  /**
   * Called once a comment is posted with the quest's `needs-answer` tag
   * removed by it, so the page reads the quest again.
   */
  onAnswered?: () => void;
}

/**
 * The composer at the foot of a quest's Discussion (#Q5719), backed by the
 * shared `ChatInput`-based `DiscussionComposer`: `@` mentions, `#` references,
 * `+` / drop / paste comment attachments and voice dictation.
 *
 * One way to send. On a quest tagged `needs-answer`, sending asks whether the
 * comment is the answer, so whether the tag goes with it (#Q6140).
 */
const QuestDiscussionComposer = (props: QuestDiscussionComposerProps) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const commentApi = useClient<QuestCommentController>();
  const [project] = useStore(currentProjectAtom);
  const questApi = useClient<QuestAttachmentController>();
  const dateTime = useInject(DateTimeProvider);
  const [body, setBody] = useState("");
  const isMobile = useIsMobile();
  const [pending, setPending] = useState<DiscussionAttachment[]>([]);
  const [uploading, setUploading] = useState(0);
  // Files waiting to go count as a draft too: a refresh must not drop them.
  const drafting = body.trim() !== "" || pending.length > 0 || uploading > 0;
  const onDraftChange = props.onDraftChange;
  useEffect(() => {
    onDraftChange?.(drafting);
  }, [drafting, onDraftChange]);
  // A draft left on a page being left must not hold the next one's refresh.
  useEffect(() => () => onDraftChange?.(false), [onDraftChange]);

  // One file at a time ahead of the post, as a feedback comment does: the
  // comment then carries ids, and a refused file is the server's sentence,
  // toasted, without losing the ones before it.
  const uploadAction = useAction<[files: File[]], void>(
    {
      handler: async (_ctx, files) => {
        setUploading((n) => n + files.length);
        try {
          for (const file of files) {
            try {
              const uploaded = await questApi.uploadAttachment({
                body: { file },
              });
              setPending((prev) => [
                ...prev,
                {
                  id: uploaded.fileId,
                  url: uploaded.url,
                  name: file.name,
                  mimeType: file.type,
                  size: file.size,
                },
              ]);
            } finally {
              setUploading((n) => n - 1);
            }
          }
        } catch (error) {
          // The files after a refused one never started: drop their tiles.
          setUploading(0);
          throw error;
        }
      },
    },
    [questApi],
  );

  // Give generic pasted images (e.g. "image.png") unique timestamped names,
  // while keeping real filenames from file picker or drag-and-drop untouched.
  const handleFiles = (files: File[]) => {
    const named = files.map((file, index) => {
      if (file.name && file.name !== "image.png") return file;
      const ext = file.name.includes(".")
        ? file.name.slice(file.name.lastIndexOf("."))
        : ".png";
      return new File([file], `pasted-${dateTime.nowMillis()}-${index}${ext}`, {
        type: file.type,
      });
    });
    void uploadAction.run(named);
  };

  // A `useAction` (#E59, #Q2328): a refused post is the server's sentence,
  // toasted by the root `ActionErrorToaster`, where it used to be an
  // unhandled rejection. The draft stays in the composer, since it is cleared
  // inside the handler on success only.
  const postAction = useAction<[answer?: boolean], void>(
    {
      handler: async (_ctx, answer) => {
        const trimmed = body.trim();
        if (!trimmed && pending.length === 0) return;
        const created = await commentApi.createQuestComment({
          params: { id: props.quest.id },
          body: {
            body: trimmed,
            ...(pending.length > 0
              ? { attachments: pending.map((file) => file.id) }
              : {}),
            ...(answer ? { answer: true } : {}),
          },
        });
        setBody("");
        setPending([]);
        props.onPosted(created);
        if (answer) props.onAnswered?.();
      },
    },
    [
      commentApi,
      body,
      pending,
      props.quest.id,
      props.onPosted,
      props.onAnswered,
    ],
  );
  const canSubmit = body.trim().length > 0 || pending.length > 0;
  const needsAnswer = (props.quest.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG);
  // Asked before the post, so the comment and the tag are one write. The
  // comment goes whatever is chosen, and closing the dialog keeps the tag. A
  // second send before the choice is dropped: a second dialog would settle
  // the first one as "keep the tag".
  const asking = useRef(false);
  const submit = async () => {
    if (asking.current) return;
    let answer = false;
    if (needsAnswer) {
      asking.current = true;
      try {
        answer = await dialog.confirm({
          title: tr("quest.discussion.answered.title"),
          description: tr("quest.discussion.answered.description"),
          confirmLabel: tr("quest.discussion.answered.remove"),
          cancelLabel: tr("quest.discussion.answered.keep"),
        });
      } finally {
        asking.current = false;
      }
    }
    await postAction.run(answer);
  };
  const posting = postAction.loading || uploadAction.loading;
  const canAttach = questApi.uploadAttachment.can();

  if (!project || !commentApi.createQuestComment.can()) return null;

  return (
    <DiscussionComposer
      projectId={props.quest.projectId}
      value={body}
      onChange={setBody}
      onSubmit={() => void submit()}
      busy={posting}
      sending={postAction.loading}
      canSubmit={canSubmit}
      members={props.members}
      onFiles={canAttach ? handleFiles : undefined}
      attachments={
        (pending.length > 0 || uploading > 0) && (
          <DiscussionAttachments
            items={pending}
            uploading={uploading}
            disabled={posting}
            onRemove={(id) =>
              setPending((prev) => prev.filter((file) => file.id !== id))
            }
          />
        )
      }
      placeholder={
        isMobile
          ? tr("quest.discussion.composer.placeholder.phone")
          : tr("quest.discussion.composer.placeholder")
      }
      submitLabel={tr("quest.discussion.composer.submit")}
      testIds={{ fileInput: "quest-comment-file" }}
    />
  );
};

export default QuestDiscussionComposer;
