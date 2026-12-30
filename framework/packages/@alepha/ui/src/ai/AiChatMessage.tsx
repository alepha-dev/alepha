import { useI18n } from "alepha/react/i18n";
import { AlarmClock, Ban, Check, Scissors, X } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../core/Button.tsx";
import { cn } from "../core/utils.ts";
import {
  type MarkdownLinkRenderer,
  MarkdownView,
} from "../markdown/MarkdownView.tsx";
import { AiChatMessageActions } from "./AiChatMessageActions.tsx";
import type {
  AiChatContentRenderer,
  AiChatFilesRenderer,
} from "./AiChatPanel.tsx";
import { AiChatUserText } from "./AiChatUserText.tsx";
import type { AiChatItem } from "./useAiChat.ts";

export interface AiChatMessageProps {
  item: AiChatItem;
  /**
   * The reply's text while its last words are still showing, drawn in place
   * of `item.content`: see `useAiChatReveal`.
   */
  streamed?: ReactNode;
  /**
   * How the assistant's links render. See `MarkdownView`'s `renderLink`.
   */
  renderLink?: MarkdownLinkRenderer;
  /**
   * How the assistant's reply renders, in place of `MarkdownView`: see
   * `AiChatViewProps.renderContent`.
   */
  renderContent?: AiChatContentRenderer;
  /**
   * How a user message's text renders, in place of raw plain text: see
   * `AiChatViewProps.renderUserContent`.
   */
  renderUserContent?: AiChatContentRenderer;
  /**
   * How a user message's files render: `AiChatViewProps.renderFiles`.
   */
  renderFiles?: AiChatFilesRenderer;
  /**
   * The words a tool step shows: `AiChat`'s `toolLabel`.
   */
  toolLabel?: AiChatToolLabel;
  /**
   * Asks the assistant to go on, from the notice under a reply that was cut
   * short. Absent, the notice shows without its button: `AiChatPanel` passes
   * it on the last line only, and never while a turn runs.
   */
  onContinue?: () => void;
  /**
   * Per-message action row rendered under finished `assistant` messages
   * (e.g. Copy, View job; #Q5420).
   */
  renderActions?: (item: AiChatItem) => ReactNode;
  /**
   * The answer's actions are drawn by the panel after what closes it (a
   * job's last card), not under its text: this message only marks itself,
   * so hovering it still shows them.
   */
  actionsAtEnd?: boolean;
}

/**
 * Names a tool step in the user's words ("Searched clients") instead of the
 * tool's own name. Return undefined to keep the default line.
 */
export type AiChatToolLabel = (
  name: string,
  state: "running" | "done" | "failed" | "denied",
) => string | undefined;

/**
 * One line of the conversation: the user's message as typed, the
 * assistant's as markdown, a tool call as a quiet one-liner.
 */
export const AiChatMessage = (props: AiChatMessageProps) => {
  const { tr } = useI18n();
  const item = props.item;

  if (item.role === "tool") {
    const name = item.name ?? "";
    const state = item.denied ? "denied" : item.isError ? "failed" : "done";
    const label =
      props.toolLabel?.(name, state) ??
      (state === "denied"
        ? tr("ai.chat.toolDenied", { default: "$1 cancelled", args: [name] })
        : state === "failed"
          ? tr("ai.chat.toolFailed", { default: "$1 failed", args: [name] })
          : tr("ai.chat.toolDone", { default: "Ran $1", args: [name] }));
    return (
      <div
        data-testid="ai-chat-tool"
        className="text-muted-foreground flex items-center gap-1.5 px-0.5 text-xs"
      >
        {state === "denied" ? (
          <Ban className="size-3.5 shrink-0" />
        ) : state === "failed" ? (
          <X className="text-danger-text size-3.5 shrink-0" />
        ) : (
          <Check className="text-success-text size-3.5 shrink-0" />
        )}
        <span>{label}</span>
      </div>
    );
  }

  if (item.role === "user" && item.notice) {
    return (
      <div
        data-testid="ai-chat-notice"
        // `self-center` sizes the row to its text: without a limit of its own
        // a long notice spills past both edges, and nothing is truncated.
        className="text-muted-foreground flex max-w-full items-center gap-1.5 self-center px-2 text-xs"
      >
        <AlarmClock aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate" title={item.notice}>
          {item.notice}
        </span>
      </div>
    );
  }

  if (item.role === "user") {
    const files = item.files ?? [];
    return (
      <div
        data-slot="ai-chat-user"
        data-testid="ai-chat-user"
        // ⚠️ Lifted in dark (#Q4663): `muted` is L 0.27 there, and the float
        // card, itself lifted to stand off the page (#Q4593), is about 0.25,
        // so the bubble melted into it. A tenth lighter, it reads as a
        // bubble on the float, the docked panel and full screen alike;
        // light mode keeps `bg-muted`.
        className="bg-muted ms-10 max-w-[calc(100%-2.5rem)] min-w-0 self-end rounded-2xl rounded-ee-md px-3.5 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap dark:bg-[color-mix(in_oklch,var(--muted),white_12%)]"
      >
        {files.length > 0 ? (
          <div
            data-testid="ai-chat-user-files"
            className={cn("whitespace-normal", item.content && "mb-2")}
          >
            {props.renderFiles ? (
              props.renderFiles(files)
            ) : (
              <ul className="flex flex-col gap-1">
                {files.map((file) => (
                  <li key={file.id}>
                    <a
                      href={file.url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-2"
                    >
                      {file.name}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        {item.content ? (
          <AiChatUserText>
            {props.renderUserContent
              ? props.renderUserContent(item.content)
              : item.content}
          </AiChatUserText>
        ) : null}
      </div>
    );
  }

  // No row at all when the host draws no actions for this message: an empty
  // one still took its top margin, below a Job session's text pieces.
  const actions = item.content ? props.renderActions?.(item) : null;
  return (
    <div
      data-testid="ai-chat-assistant"
      data-answer-end={props.actionsAtEnd ? "" : undefined}
      // The thread's own gap spaces the rows: a paragraph's margin at the
      // edge of a message would add to it, so text sits farther from a
      // fold or a card than they sit from each other.
      className={`group/message me-4 max-w-[calc(100%-1rem)] min-w-0 self-start text-sm leading-relaxed break-words [&_[data-slot=markdown-view]>:first-child]:mt-0 [&_[data-slot=markdown-view]>:last-child]:mb-0`}
    >
      {item.content ? (
        props.streamed ? (
          props.streamed
        ) : props.renderContent ? (
          props.renderContent(item.content)
        ) : (
          <MarkdownView content={item.content} renderLink={props.renderLink} />
        )
      ) : null}
      {item.cut ? (
        <div
          data-testid="ai-chat-cut"
          role="status"
          className="text-warning-text mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
        >
          <Scissors className="size-3.5 shrink-0" />
          <span>
            {tr("ai.chat.cut", {
              default:
                "This answer was cut short: it reached the length limit. Ask a narrower question, or continue.",
            })}
          </span>
          {props.onContinue ? (
            <Button
              type="button"
              variant="outlined"
              size="xs"
              onClick={props.onContinue}
            >
              {tr("ai.chat.continue", { default: "Continue" })}
            </Button>
          ) : null}
        </div>
      ) : null}
      {!props.actionsAtEnd && actions != null && actions !== false ? (
        <AiChatMessageActions>{actions}</AiChatMessageActions>
      ) : null}
    </div>
  );
};
