import { UserAvatar } from "@alepha/ui";
import { useClient } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { type ReactNode, useEffect, useRef } from "react";

import type { SearchController } from "../../../../../api/controllers/SearchController.ts";
import ChatInput, {
  type ChatInputReference,
  type ChatInputTestIds,
} from "../chat-input/ChatInput.tsx";
import { useChatInputDictation } from "../chat-input/useChatInputDictation.ts";

export interface DiscussionComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /**
   * A write is in flight: the box freezes and the send button disables together.
   */
  busy: boolean;
  /**
   * The post the button started is in flight: the button spins. Apart from
   * `busy`, which also covers the page's other writes (an upload, a delete),
   * so the button never spins for work it did not start.
   */
  sending?: boolean;
  /**
   * Whether there is something to post. Defaults to a non-blank `value`; a
   * composer that also posts attachments widens it.
   */
  canSubmit?: boolean;
  placeholder: string;
  submitLabel: string;
  /**
   * Project id for `#` typed reference search (`#Q`, `#F`, `#E`). Omit outside
   * a project context (e.g. a feedback reporter's sheet).
   */
  projectId?: number;
  /**
   * The handles the `@` picker offers and highlights.
   */
  members?: string[];
  /**
   * Files picked from `+`, dropped on the composer, or pasted from the
   * clipboard. When omitted, `+` attach is hidden.
   */
  onFiles?: (files: File[]) => void;
  /**
   * Inside the ChatInput box above the text: the files waiting to go with the
   * comment.
   */
  attachments?: ReactNode;
  /**
   * Surface-specific controls rendered on the left side of the ChatInput
   * toolbar beside `+` (e.g. Quest's Answer button when tagged `needs-answer`).
   */
  toolbarStart?: ReactNode;
  /**
   * Below the composer: a line saying who will be notified.
   */
  hint?: ReactNode;
  /**
   * Optional test-id overrides for `ChatInput` slots.
   */
  testIds?: ChatInputTestIds;
}

/**
 * The composer at the foot of a discussion, shared by quests, feedback items,
 * and errors (#E185, #Q5719): the viewer's avatar in the feed's gutter beside
 * Lore's official `ChatInput` with `@` mentions, `#` references, `+` / drop /
 * paste attachments, voice dictation, and surface-specific slots.
 *
 * It holds no state of its own: the draft, the post, and any pending
 * attachments belong to the caller, since each surface posts to its own
 * endpoint.
 */
const DiscussionComposer = (props: DiscussionComposerProps) => {
  const auth = useAuth();
  const searchApi = useClient<SearchController>();
  const valueRef = useRef(props.value);
  valueRef.current = props.value;
  const dictation = useChatInputDictation(
    () => valueRef.current,
    props.onChange,
  );
  const abortDictation = dictation.abort;
  useEffect(() => {
    if (props.busy) abortDictation();
  }, [props.busy, abortDictation]);

  const canSubmit = props.canSubmit ?? props.value.trim().length > 0;
  const memberHandles = props.members
    ? [...new Set(props.members.map((m) => m.trim()).filter(Boolean))]
    : [];

  const canSearchReferences =
    props.projectId !== undefined && searchApi.search.can();

  // Direct `useClient()` call (no `useQuery`): `ChatInput` owns the debounce
  // timer and cancellation lifecycle for its `#` reference combobox.
  const searchReferences = async (
    query: string,
  ): Promise<ChatInputReference[]> => {
    if (props.projectId === undefined) return [];
    const trimmed = query.trim();
    if (!trimmed) return [];
    const q = /^[QFE]\d+$/i.test(trimmed) ? `#${trimmed}` : trimmed;
    const result = await searchApi.search({
      params: { projectId: props.projectId },
      query: { q, limit: 8 },
    });
    const out: ChatInputReference[] = [];
    for (const hit of result.hits) {
      if (hit.kind === "quest") {
        out.push({ ref: `Q${hit.shortId}`, kind: "quest", title: hit.title });
      } else if (hit.kind === "folio") {
        out.push({ ref: `F${hit.shortId}`, kind: "folio", title: hit.title });
      } else if (hit.kind === "epic") {
        out.push({ ref: `E${hit.shortId}`, kind: "epic", title: hit.title });
      }
    }
    return out;
  };

  const handleSend = () => {
    if (!canSubmit || props.busy) return;
    dictation.abort();
    props.onSubmit();
  };

  return (
    <div
      data-slot="discussion-composer"
      className="flex items-start gap-3 px-1 pt-3"
    >
      <UserAvatar
        public
        user={auth.user}
        className="mt-2 size-7 shrink-0"
        alt=""
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <ChatInput
          value={props.value}
          onValueChange={props.onChange}
          label={props.placeholder}
          placeholder={props.placeholder}
          disabled={props.busy}
          onSend={handleSend}
          canSend={canSubmit}
          sending={props.sending}
          sendLabel={props.submitLabel}
          onFiles={props.onFiles}
          attachDisabled={props.busy}
          attachments={
            props.attachments ? (
              <div className="px-3 pt-2.5 empty:hidden">
                {props.attachments}
              </div>
            ) : undefined
          }
          toolbarStart={props.toolbarStart}
          dictation={dictation}
          mentions={
            memberHandles.length > 0
              ? {
                  candidates: memberHandles.map((handle) => ({
                    handle,
                    label: handle,
                  })),
                  handles: memberHandles,
                }
              : undefined
          }
          references={
            canSearchReferences ? { search: searchReferences } : undefined
          }
          testIds={{
            root: "discussion-composer-root",
            input: "discussion-composer-input",
            send: "discussion-composer-send",
            add: "discussion-composer-add",
            addFiles: "discussion-composer-add-files",
            fileInput: "discussion-composer-file",
            mentions: "discussion-composer-mentions",
            references: "discussion-composer-references",
            ...props.testIds,
          }}
        />
        {props.hint && (
          <span className="text-muted-foreground px-1 text-xs">
            {props.hint}
          </span>
        )}
      </div>
    </div>
  );
};

export default DiscussionComposer;
