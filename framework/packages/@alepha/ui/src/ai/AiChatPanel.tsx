import { useI18n } from "alepha/react/i18n";
import {
  ArrowDown,
  Maximize2,
  Minimize2,
  Minus,
  SquarePen,
  Sparkles,
  X,
} from "lucide-react";
import {
  type ComponentType,
  type HTMLAttributes,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Alert, AlertDescription } from "../core/Alert.tsx";
import { Spinner } from "../core/Spinner.tsx";
import { cn } from "../core/utils.ts";
import {
  type MarkdownLinkRenderer,
  MarkdownView,
} from "../markdown/MarkdownView.tsx";
import { AiChatComposer, type AiChatComposerProps } from "./AiChatComposer.tsx";
import {
  AiChatConfirmCard,
  type AiChatConfirmCardProps,
} from "./AiChatConfirmCard.tsx";
import { AiChatEmpty, type AiChatSuggestion } from "./AiChatEmpty.tsx";
import { AiChatHeaderButton } from "./AiChatHeaderButton.tsx";
import { AiChatHistory } from "./AiChatHistory.tsx";
import { AiChatMessage, type AiChatToolLabel } from "./AiChatMessage.tsx";
import { AiChatMessageActions } from "./AiChatMessageActions.tsx";
import { animateAiChatComposer } from "./aiChatMotion.ts";
import { AiChatStreamedText } from "./AiChatStreamedText.tsx";
import { AiChatThreadSkeleton } from "./AiChatThreadSkeleton.tsx";
import {
  type AiChatToolExtraContext,
  type AiChatToolStep,
  type AiChatToolSummary,
  AiChatToolTrace,
} from "./AiChatToolTrace.tsx";
import type { AiChatFile, AiChatItem, UseAiChat } from "./useAiChat.ts";
import { useAiChatReveal } from "./useAiChatReveal.ts";

/**
 * What the conversation looks like, whatever holds it: the props `AiChat`
 * passes through to its panel.
 */
export interface AiChatViewProps {
  /**
   * The panel's title. Defaults to "Assistant".
   */
  title?: string;
  /**
   * A second line under the title, quieter: the model that answers, say.
   */
  subtitle?: string;
  /**
   * The mark beside the title, and on the minimized pill: the app's own
   * agent, say. Defaults to a sparkle.
   */
  icon?: ReactNode;
  /**
   * What a new conversation opens on, above the suggestions, in place of the
   * default sparkle and "What do you want to do?". The suggestions stay.
   * `false` shows nothing there.
   */
  emptyHero?: ReactNode;
  /**
   * Centre a new conversation's hero and suggestions in the thread, as a
   * welcome, rather than resting them at its bottom, above the composer.
   * Defaults to `false`.
   */
  emptyCentered?: boolean;
  /**
   * Put a new conversation's composer in the middle of the thread, right
   * under the hero, as one centred block with `emptyFooter`. The first
   * message sent glides that same composer down to its usual place, at once
   * where the reader asked for less motion. Defaults to `false`.
   */
  emptyComposer?: boolean;
  /**
   * What sits under the composer while `emptyComposer` centres it: questions
   * to start from, say.
   */
  emptyFooter?: ReactNode;
  /**
   * The composer's placeholder. Defaults to "Ask the assistant".
   */
  placeholder?: string;
  /**
   * Focus the composer when the panel opens, or comes back from the pill.
   * Default true. Never on a touch screen, where it would open the keyboard.
   */
  focusOnOpen?: boolean;
  /**
   * Renders the composer in place of `AiChatComposer`, with the props it
   * would get: an app with its own message box (attachments, commands,
   * dictation) keeps the panel and swaps the field. It must call `onSend`
   * and `onStop` as `AiChatComposer` does, and honour `busy` and `waiting`.
   */
  renderComposer?: (props: AiChatComposerProps) => ReactNode;
  /**
   * The app's own controls in the panel's header, before the history menu:
   * a link to the assistant's help page, say. `AiChatHeaderButton` gives an
   * icon button the same look and tooltip as the panel's own.
   */
  headerActions?: ReactNode;
  /**
   * The app's own controls on the title's line, right after it: a switch of
   * whom the panel talks to, say. The title still truncates before them.
   */
  titleActions?: ReactNode;
  /**
   * Offer the list of past conversations, in a header menu. Default true.
   */
  history?: boolean;
  /**
   * Questions a new conversation offers to start from.
   */
  suggestions?: AiChatSuggestion[];
  /**
   * Names each tool step in the user's words ("Searched clients"), running
   * and done. Without it a step shows the tool's own name.
   */
  toolLabel?: AiChatToolLabel;
  /**
   * The folded line over a run of tool calls ("Read 2 quests, 1 folio").
   * Without it, the line says how many tools ran.
   */
  toolSummary?: AiChatToolSummary;
  /**
   * A confirmation card per tool name, in place of the generic field list:
   * an app shows a booking as a booking. It gets the pending call as the
   * server stored it, and the approve and deny callbacks.
   */
  confirmCards?: Record<string, ComponentType<AiChatConfirmCardProps>>;
  /**
   * The confirmation card of every tool with none in `confirmCards`, in
   * place of the generic field list: an app that titles each call from its
   * input ("Deletes epic 3") gives one card for all of them.
   */
  confirmCard?: ComponentType<AiChatConfirmCardProps>;
  /**
   * How links in the assistant's replies render (`MarkdownView`'s
   * `renderLink`): route the paths the app knows, leave the rest as text.
   */
  renderLink?: MarkdownLinkRenderer;
  /**
   * How an assistant reply renders, streamed or done, in place of the
   * default `MarkdownView` (which takes `renderLink`): an app with its own
   * markdown, references resolved to links for instance, renders it here.
   */
  renderContent?: AiChatContentRenderer;
  /**
   * How a user message's text renders, in place of raw plain text: an app
   * that links inline references inside prompts renders them here while
   * keeping the user bubble's `whitespace-pre-wrap` layout.
   */
  renderUserContent?: AiChatContentRenderer;
  /**
   * How the files a user sent with a message render, above its text: an
   * app with attachments draws its own tiles, images zoomable. Without it,
   * each file is a link.
   */
  renderFiles?: AiChatFilesRenderer;
  /**
   * When set, expands the trace holding this step id, opens its drawer, and
   * scrolls it into view (#Q5419, #Q5421).
   */
  focusedStepId?: string;
  /**
   * Per-message action row rendered under finished `assistant` messages (#Q5420).
   */
  renderMessageActions?: (item: AiChatItem) => ReactNode;
  /**
   * Optional domain-specific extra UI anchored to a tool step inside
   * `AiChatToolTrace` (e.g. an expandable inline child job card).
   */
  renderToolExtra?: (
    step: AiChatToolStep,
    context: AiChatToolExtraContext,
  ) => ReactNode;
  /**
   * Draws a step's `detail` (the path a call read, a command) in place of its
   * text, such as a button that opens the file. Return nothing to keep the
   * text.
   */
  renderToolDetail?: (step: AiChatToolStep) => ReactNode;
  /**
   * A tool step that matters, drawn as a card of its own in the thread
   * instead of a line in its run: a step this returns a node for becomes
   * its own row, in its place in the thread, and ends the run of calls
   * before it. Every other step stays a plain line of its folded run.
   */
  renderToolCard?: (step: AiChatToolStep) => ReactNode;
  /**
   * Optional domain-specific nodes rendered after the thread's rows (for
   * example timestamp-ordered fallback cards not anchored to a tool step).
   */
  renderAfterItems?: ReactNode;
  /**
   * Drawn in place of the busy row (the spinner and "Thinking…") while a
   * turn is in flight and no text streams yet, when the app knows better
   * what the turn waits on: a job still waiting for a slot on its machine,
   * for instance. While set, the turn's trace shows no spinner either.
   */
  busyIndicator?: ReactNode;
  /**
   * What the turn does while no call is in flight, in place of "Thinking…":
   * an app whose turn waits on work it started says so.
   */
  busyLabel?: string;
  /**
   * The app's own mark for a working turn, in place of the default spinner:
   * on the thinking row and on the line of a run of tool calls. Give it a
   * spinner's size (`size-3.5`), and hide it from assistive tech, since the
   * row already says what happens.
   */
  spinner?: ReactNode;
}

/**
 * Renders an assistant reply's markdown. See `AiChatViewProps.renderContent`.
 */
export type AiChatContentRenderer = (content: string) => ReactNode;

/**
 * Renders the files of a user's message. See `AiChatViewProps.renderFiles`.
 */
export type AiChatFilesRenderer = (files: AiChatFile[]) => ReactNode;

export interface AiChatPanelProps extends AiChatViewProps {
  /**
   * The conversation to show, from `useAiChat()`.
   */
  chat: UseAiChat;
  /**
   * The chat's scope and persona (`UseAiChatOptions`), which narrow the
   * history to the conversations they started.
   */
  scope?: string;
  persona?: string;
  onClose: () => void;
  /**
   * Fold the panel away without ending the conversation. Without it the
   * header has no minimize button.
   */
  onMinimize?: () => void;
  /**
   * Toggle full screen, the way an image lightbox maximizes. Without it the
   * header has no full screen button.
   */
  onMaximize?: () => void;
  /**
   * Custom accessible label and tooltip for the maximize button when not
   * maximized (defaults to `"Full screen"`).
   */
  maximizeLabel?: string;
  /**
   * The panel fills the screen: constrains thread and composer to `max-w-3xl`
   * and reads the button as the way back (#Q5420).
   */
  maximized?: boolean;
  /**
   * Hides the panel's built-in header when an outer shell supplies its own
   * top bar (#Q5420).
   */
  hideHeader?: boolean;
  /**
   * Renders the title, so a shell can give it its own element (a drawer
   * names its dialog with it). Defaults to a heading.
   */
  renderTitle?: (title: string, className: string) => ReactNode;
  /**
   * Spread on the header: a floating container makes it the handle the card
   * is dragged by.
   */
  headerProps?: HTMLAttributes<HTMLDivElement>;
}

/**
 * The conversation itself, with no container: a quiet header (history menu,
 * new conversation, minimize, full screen, close, each named by a
 * tooltip), the thread with its tool steps and a confirmation card for every
 * mutation the assistant wants to run, and the composer. `AiChat` puts it in a drawer or in a dock; an app with its own
 * container renders it there, with the `useAiChat()` it owns.
 */
export const AiChatPanel = (props: AiChatPanelProps) => {
  const { tr } = useI18n();
  const { chat } = props;
  const thread = useRef<HTMLDivElement>(null);
  const busy = chat.loading && !chat.pending;
  const empty = chat.items.length === 0 && !chat.streaming && !busy;
  // A stored conversation loading, not a turn running: its transcript is
  // on the way, so the thread shows its shape rather than Thinking….
  const opening =
    busy && !chat.answering && chat.items.length === 0 && !chat.streaming;

  // The thread follows its newest line only while the reader is at the
  // bottom (#Q5797): once they scroll up to read, a new line no longer pulls
  // them down, and a button brings them back. Opening a conversation and
  // sending a message land at the bottom again.
  const pinned = useRef(true);
  // The conversation the reader scrolled up in, if any: another one opens
  // at the bottom, with no button.
  const conversation = chat.conversationId ?? "new";
  const [scrolledUpIn, setScrolledUpIn] = useState<string | undefined>();
  const scrolledUp = scrolledUpIn === conversation;
  const toBottom = () => {
    const node = thread.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  };
  const pin = () => {
    pinned.current = true;
    setScrolledUpIn(undefined);
    toBottom();
  };
  const onThreadScroll = () => {
    const node = thread.current;
    if (!node) return;
    const atBottom =
      node.scrollHeight - node.scrollTop - node.clientHeight <=
      AI_CHAT_PIN_THRESHOLD_PX;
    pinned.current = atBottom;
    setScrolledUpIn(atBottom ? undefined : conversation);
  };
  const send = (message: string) => {
    pin();
    return chat.send(message);
  };

  const follow = () => {
    if (pinned.current) toBottom();
  };

  // The text a turn writes flows in, and only that text renders as it does.
  const { reveal, tail } = useAiChatReveal(chat);
  const streamed = (
    <AiChatStreamedText reveal={reveal} onShown={follow}>
      {(text) =>
        props.renderContent ? (
          props.renderContent(text)
        ) : (
          <MarkdownView content={text} renderLink={props.renderLink} />
        )
      }
    </AiChatStreamedText>
  );

  useEffect(() => {
    follow();
  }, [chat.items.length, chat.streaming, chat.activity, chat.pending]);

  // Another conversation opens at its newest line.
  useEffect(() => {
    pinned.current = true;
    toBottom();
  }, [conversation]);

  // A new conversation's composer sits in the middle (`emptyComposer`), then
  // glides to the bottom with the first message. It is the same element in
  // both places, so what it holds (a draft, files, the focus) stays.
  const composerBand = useRef<HTMLDivElement>(null);
  const centredTop = useRef<number | undefined>(undefined);
  const centred = empty && Boolean(props.emptyComposer);
  const sent = chat.items.length > 0;
  useLayoutEffect(() => {
    const band = composerBand.current;
    const node = thread.current;
    if (!band || !node) return;
    if (!centred) {
      const from = centredTop.current;
      centredTop.current = undefined;
      // Opening a stored conversation leaves the middle too: no glide there.
      if (from !== undefined && sent) animateAiChatComposer(band, from);
      return;
    }
    const measure = () => {
      centredTop.current = band.getBoundingClientRect().top;
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // The draft grows the composer without a render of the panel.
    const observer = new ResizeObserver(measure);
    observer.observe(band);
    observer.observe(node);
    return () => observer.disconnect();
  }, [centred, sent]);

  const rows = groupToolRuns(
    chat.items,
    chat.activity,
    chat.conversationId ?? "new",
    props.renderToolCard,
  );
  const lastRow = rows[rows.length - 1];
  // The answer the after-items close (a job's last card): its last text,
  // once the turn is over. Its actions (Copy) are drawn after those cards,
  // so they end the whole answer, even when steps follow its text.
  const lastUser = rows.findLastIndex(
    (row) => row.kind === "message" && row.item.role === "user",
  );
  const answerEnd =
    props.renderAfterItems && !chat.streaming && !busy
      ? rows.findLast(
          (row, index): row is Extract<AiChatRow, { kind: "message" }> =>
            index > lastUser &&
            row.kind === "message" &&
            row.item.role === "assistant",
        )
      : undefined;
  const answerEndActions = answerEnd
    ? props.renderMessageActions?.(answerEnd.item)
    : undefined;
  // The turn's trace, when the thread ends on one: it carries the turn's
  // spinner and "Thinking…" between calls, in its own row, so the thread
  // never adds and removes a row as each call starts and ends (#Q5215).
  const turnTrace =
    busy && !props.busyIndicator && !chat.streaming && lastRow?.kind === "tools"
      ? lastRow
      : undefined;

  const Card = chat.pending
    ? (props.confirmCards?.[chat.pending.name] ??
      props.confirmCard ??
      AiChatConfirmCard)
    : undefined;

  const title = props.title ?? tr("ai.chat.title", { default: "Assistant" });
  const titleClassName = "min-w-0 truncate text-base font-medium";

  return (
    <div data-testid="ai-chat" className="flex h-full min-h-0 w-full flex-col">
      {/* `h-14`, the height of `AppShell`'s header: docked beside a page, the
          two headers' bottom lines continue each other (#Q3584). */}
      {!props.hideHeader && (
        <div
          {...props.headerProps}
          data-testid="ai-chat-header"
          className={cn(
            "border-border flex h-14 shrink-0 items-center gap-2 border-b ps-4 pe-2.5",
            props.headerProps?.className,
          )}
        >
          {props.icon ?? <Sparkles className="text-primary size-4 shrink-0" />}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 items-center gap-1">
              {props.renderTitle ? (
                props.renderTitle(title, titleClassName)
              ) : (
                <h2 className={titleClassName}>{title}</h2>
              )}
              {props.titleActions && (
                <div
                  data-slot="ai-chat-title-actions"
                  className="flex shrink-0 items-center"
                >
                  {props.titleActions}
                </div>
              )}
            </div>
            {props.subtitle && (
              <p
                data-testid="ai-chat-subtitle"
                className="text-muted-foreground truncate text-xs leading-tight"
              >
                {props.subtitle}
              </p>
            )}
          </div>
          {props.headerActions}
          {props.history !== false && (
            <AiChatHistory
              current={chat.conversationId}
              scope={props.scope}
              persona={props.persona}
              disabled={chat.loading}
              onOpen={(id) => chat.open(id)}
            />
          )}
          <AiChatHeaderButton
            disabled={chat.loading || empty}
            label={tr("ai.chat.new", { default: "New conversation" })}
            onClick={() => chat.open(undefined)}
          >
            <SquarePen className="size-4" />
          </AiChatHeaderButton>
          {props.onMinimize && (
            <AiChatHeaderButton
              label={tr("ai.chat.minimize", { default: "Minimize" })}
              onClick={props.onMinimize}
            >
              <Minus className="size-4" />
            </AiChatHeaderButton>
          )}
          {props.onMaximize && (
            <AiChatHeaderButton
              data-testid="ai-chat-maximize"
              aria-pressed={Boolean(props.maximized)}
              label={
                props.maximized
                  ? tr("ai.chat.exitFullscreen", {
                      default: "Exit full screen",
                    })
                  : (props.maximizeLabel ??
                    tr("ai.chat.fullscreen", { default: "Full screen" }))
              }
              onClick={props.onMaximize}
            >
              {props.maximized ? (
                <Minimize2 className="size-4" />
              ) : (
                <Maximize2 className="size-4" />
              )}
            </AiChatHeaderButton>
          )}
          <AiChatHeaderButton
            label={tr("ai.chat.close", { default: "Close" })}
            onClick={props.onClose}
          >
            <X className="size-4" />
          </AiChatHeaderButton>
        </div>
      )}
      <div
        ref={thread}
        onScroll={onThreadScroll}
        data-testid="ai-chat-thread"
        // The skeleton is hidden from assistive tech: the thread says it is
        // loading instead.
        aria-busy={opening || undefined}
        // Full-height scroll container so the vertical scrollbar runs flush
        // to the bottom edge of the pane, with the composer sticky at the foot
        // (#Q5662). `overflow-x-hidden`: a line wider than the column scrolls
        // inside itself, never the whole thread sideways (#Q4546).
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto"
      >
        <div
          data-testid="ai-chat-thread-inner"
          // `shrink-0` on every line: in a scrolling column a card (overflow
          // hidden, so no content minimum) would shrink to its border once
          // the thread outgrows the panel (#Q3174). `grow shrink-0` lets the
          // thread fill the space above the composer when short (preserving
          // `emptyCentered`) while never compressing overflowing content.
          className={cn(
            "group/thread flex w-full shrink-0 flex-col gap-4 px-4 pt-4 *:shrink-0",
            centred ? "mt-auto" : "grow",
            empty ? "pb-4" : "pb-10",
            props.maximized && "mx-auto max-w-3xl",
          )}
        >
          {empty ? (
            <AiChatEmpty
              hero={props.emptyHero}
              centered={props.emptyCentered}
              suggestions={props.suggestions}
              disabled={chat.loading}
              onPick={(prompt) => send(prompt)}
            />
          ) : (
            <>
              {opening && <AiChatThreadSkeleton />}
              {rows.map((row) =>
                row.kind === "card" ? (
                  <div
                    key={row.key}
                    data-testid="ai-chat-tool-card"
                    // A step another card already shows draws an empty one.
                    className="me-4 flex max-w-[calc(100%-1rem)] min-w-0 flex-col empty:hidden"
                  >
                    {row.node}
                  </div>
                ) : row.kind === "tools" ? (
                  <AiChatToolTrace
                    key={row.key}
                    tools={row.tools}
                    busy={row === turnTrace}
                    busyLabel={props.busyLabel}
                    startedAt={row.startedAt}
                    finishedAt={row.finishedAt}
                    jobUrl={row.jobUrl}
                    focusedStepId={props.focusedStepId}
                    label={props.toolLabel}
                    summary={props.toolSummary}
                    renderContent={props.renderContent}
                    renderToolExtra={props.renderToolExtra}
                    renderToolDetail={props.renderToolDetail}
                    spinner={props.spinner}
                  />
                ) : (
                  <AiChatMessage
                    key={row.item.id}
                    item={row.item}
                    streamed={row.item === tail ? streamed : undefined}
                    renderLink={props.renderLink}
                    renderContent={props.renderContent}
                    renderUserContent={props.renderUserContent}
                    renderFiles={props.renderFiles}
                    toolLabel={props.toolLabel}
                    renderActions={props.renderMessageActions}
                    actionsAtEnd={row === answerEnd}
                    // Only where continuing still means "this answer": the
                    // last line, with no turn running and no card waiting.
                    onContinue={
                      row.item.cut &&
                      row.item === chat.items[chat.items.length - 1] &&
                      !chat.loading &&
                      !chat.pending
                        ? () =>
                            void send(
                              tr("ai.chat.continueMessage", {
                                default: "Continue",
                              }),
                            )
                        : undefined
                    }
                  />
                ),
              )}
              {props.renderAfterItems ? (
                <div className="group/message me-4 flex max-w-[calc(100%-1rem)] min-w-0 flex-col">
                  <div className="flex flex-col gap-4">
                    {props.renderAfterItems}
                  </div>
                  {answerEndActions != null && answerEndActions !== false ? (
                    <AiChatMessageActions>
                      {answerEndActions}
                    </AiChatMessageActions>
                  ) : null}
                </div>
              ) : null}
              {chat.streaming && (
                <div
                  data-testid="ai-chat-streaming"
                  className="me-4 max-w-[calc(100%-1rem)] min-w-0 self-start text-sm leading-relaxed break-words"
                >
                  {streamed}
                </div>
              )}
              {busy && !opening && !chat.streaming && props.busyIndicator}
              {busy &&
                !opening &&
                !turnTrace &&
                !chat.streaming &&
                !props.busyIndicator && (
                  <div
                    data-testid="ai-chat-thinking"
                    className="text-muted-foreground flex items-center gap-1.5 px-0.5 text-xs"
                    aria-live="polite"
                  >
                    {props.spinner ?? <Spinner className="size-3.5" />}
                    {props.busyLabel ??
                      tr("ai.chat.thinking", { default: "Thinking…" })}
                  </div>
                )}
              {chat.pending?.kind === "confirm" && Card && (
                <Card
                  pending={chat.pending}
                  loading={chat.loading}
                  onApprove={() => chat.approve()}
                  onDeny={() => chat.deny()}
                />
              )}
            </>
          )}
          {chat.error && (
            <Alert variant="destructive" data-testid="ai-chat-error">
              <AlertDescription>{chat.error}</AlertDescription>
            </Alert>
          )}
        </div>
        <div
          ref={composerBand}
          data-testid="ai-chat-composer-band"
          data-centered={centred || undefined}
          className={cn(
            "z-10 shrink-0 px-3 pt-1 pb-2.5",
            centred
              ? "relative"
              : "sticky bottom-0 mt-auto bg-[var(--ai-chat-surface,var(--background))] before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-5 before:[background:linear-gradient(to_top,var(--ai-chat-surface,var(--background)),transparent)]",
          )}
        >
          {scrolledUp && !empty && (
            <button
              type="button"
              data-testid="ai-chat-jump-latest"
              onClick={pin}
              className="bg-background text-muted-foreground hover:text-foreground hover:bg-hover absolute bottom-full left-1/2 mb-2 flex -translate-x-1/2 items-center gap-1 rounded-full border px-2.5 py-1 text-xs shadow-sm"
            >
              <ArrowDown className="size-3.5" aria-hidden="true" />
              {tr("ai.chat.jumpToLatest", { default: "Jump to latest" })}
            </button>
          )}
          <div
            data-testid="ai-chat-composer-inner"
            className={cn("w-full", props.maximized && "mx-auto max-w-3xl")}
          >
            {(() => {
              const composer: AiChatComposerProps = {
                busy,
                waiting: chat.pending?.kind === "confirm",
                placeholder: props.placeholder,
                focusOnOpen: props.focusOnOpen !== false,
                onSend: (message) => void send(message),
                onStop: () => chat.stop(),
              };
              return props.renderComposer ? (
                props.renderComposer(composer)
              ) : (
                <AiChatComposer {...composer} />
              );
            })()}
          </div>
        </div>
        {centred && (
          <div
            data-testid="ai-chat-empty-footer"
            className={cn(
              "mb-auto w-full shrink-0 px-4 pt-2 pb-4",
              props.maximized && "mx-auto max-w-3xl",
            )}
          >
            {props.emptyFooter}
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * How near the bottom, in pixels, the thread still counts as at it: a
 * reader a line or so up still follows the conversation.
 */
const AI_CHAT_PIN_THRESHOLD_PX = 48;

/**
 * One line of the thread: a message, or a run of consecutive tool calls
 * folded into one trace.
 */
type AiChatRow =
  | { kind: "message"; item: AiChatItem }
  | { kind: "card"; key: string; node: ReactNode }
  | {
      kind: "tools";
      key: string;
      tools: AiChatToolStep[];
      startedAt?: string;
      finishedAt?: string;
      jobUrl?: string;
    };

/**
 * The thread's lines, with each run of consecutive tool calls as one row.
 * The call in flight (`activity`) joins the run it continues, or starts one.
 */
const groupToolRuns = (
  items: AiChatItem[],
  activity: string | undefined,
  conversation: string,
  renderToolCard?: (step: AiChatToolStep) => ReactNode,
): AiChatRow[] => {
  const rows: AiChatRow[] = [];
  // A run is keyed by its conversation and its place in the thread, which
  // the rows before it fix: the run a call in flight starts keeps its key,
  // and so its row and its open state, once that call ends (#Q5215), and a
  // run of another conversation opened in the same panel is another row.
  const add = (
    step: AiChatToolStep,
    meta?: { startedAt?: string; finishedAt?: string; jobUrl?: string },
  ) => {
    const last = rows[rows.length - 1];
    if (last?.kind === "tools") {
      last.tools.push(step);
      if (meta?.startedAt && !last.startedAt) last.startedAt = meta.startedAt;
      if (meta?.finishedAt) last.finishedAt = meta.finishedAt;
      if (meta?.jobUrl && !last.jobUrl) last.jobUrl = meta.jobUrl;
    } else {
      rows.push({
        kind: "tools",
        key: `${conversation}-tools-${rows.length}`,
        tools: [step],
        ...(meta?.startedAt ? { startedAt: meta.startedAt } : {}),
        ...(meta?.finishedAt ? { finishedAt: meta.finishedAt } : {}),
        ...(meta?.jobUrl ? { jobUrl: meta.jobUrl } : {}),
      });
    }
  };
  for (const item of items) {
    if (item.role === "tool") {
      const step: AiChatToolStep = {
        ...(item.stepId ? { id: item.stepId } : {}),
        name: item.name ?? "",
        state: item.running
          ? "running"
          : item.denied
            ? "denied"
            : item.isError
              ? "failed"
              : "done",
        ...(item.background ? { background: true } : {}),
        ...(item.kind ? { kind: item.kind } : {}),
        ...(item.detail ? { detail: item.detail } : {}),
        ...(item.result !== undefined ? { result: item.result } : {}),
        ...(item.startedAt ? { startedAt: item.startedAt } : {}),
        ...(item.durationMs !== undefined
          ? { durationMs: item.durationMs }
          : {}),
        ...(item.previewTruncated ? { previewTruncated: true } : {}),
        ...(item.jobUrl ? { jobUrl: item.jobUrl } : {}),
        ...(item.summary ? { summary: item.summary } : {}),
        ...(item.card !== undefined ? { card: item.card } : {}),
      };
      // A step that matters is a card of its own, where it came: the run
      // before it ends there, and the next call starts another.
      const card = renderToolCard?.(step);
      if (card !== null && card !== undefined && card !== false) {
        rows.push({
          kind: "card",
          key: `${conversation}-card-${item.id}`,
          node: card,
        });
        continue;
      }
      add(step, {
        startedAt: item.turnStartedAt,
        finishedAt: item.turnFinishedAt,
        jobUrl: item.jobUrl,
      });
    } else {
      rows.push({ kind: "message", item });
    }
  }
  const lastRow = rows[rows.length - 1];
  const alreadyHasRunning =
    lastRow?.kind === "tools" &&
    lastRow.tools.some((step) => step.state === "running" && !step.background);
  if (activity && !alreadyHasRunning) {
    add({ name: activity, state: "running" });
  }
  return rows;
};
