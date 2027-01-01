import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import {
  ArrowUp,
  CornerDownLeft,
  Mic,
  Paperclip,
  Plus,
  Square,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import ChatInputHighlight from "./ChatInputHighlight.tsx";

/**
 * Who the `@` popup offers: a member, or an agent.
 */
export interface ChatInputMention {
  /**
   * What is inserted after the `@`.
   */
  handle: string;
  /**
   * The name shown beside the handle.
   */
  label: string;
  /**
   * Drawn before the handle: an agent's avatar, say.
   */
  icon?: ReactNode;
  /**
   * Listed before the others (the agents, in a room).
   */
  first?: boolean;
}

/**
 * One `/` command of a surface: `/clear` runs an action and clears the box;
 * a skill sets `insert` (e.g. `"/deploy "`) to insert the command and keep
 * the caret after it (#Q5422).
 */
export interface ChatInputCommand {
  /**
   * Typed after the `/`, without it: `clear`.
   */
  name: string;
  /**
   * One line, shown beside the name.
   */
  description: string;
  /**
   * When set, picking the command writes this string into the input and
   * places the caret after it instead of clearing the input and calling `run`.
   */
  insert?: string;
  run?: () => void;
}

/**
 * One `#` reference the picker offers: a quest, a folio or an epic (#Q5422).
 */
export interface ChatInputReference {
  /**
   * Token inserted after `#`, e.g. `Q12`, `F7`, `E3`.
   */
  ref: string;
  kind: "quest" | "folio" | "epic";
  title: string;
}

/**
 * Dictation, as `useVoiceDictation` gives it: the surface owns the hook,
 * since what a finished phrase does to the text is its business.
 */
export interface ChatInputDictation {
  supported: boolean;
  listening: boolean;
  interim: string;
  toggle: () => void;
}

/**
 * The parts a spec or an end-to-end test finds by `data-testid`: each
 * surface keeps the names it had before it shared this input.
 */
export type ChatInputTestIds = Partial<
  Record<
    | "root"
    | "input"
    | "add"
    | "addFiles"
    | "fileInput"
    | "dictate"
    | "dictationStatus"
    | "send"
    | "stop"
    | "queue"
    | "mentions"
    | "commands"
    | "references",
    string
  >
>;

export interface ChatInputProps {
  value: string;
  onValueChange: (value: string) => void;
  /**
   * The textarea's accessible name.
   */
  label: string;
  placeholder?: string;
  name?: string;
  maxLength?: number;
  autoFocus?: boolean;
  invalid?: boolean;
  /**
   * The textarea refuses typing: an assistant waiting on a confirmation.
   */
  disabled?: boolean;
  /**
   * Enter sends and Shift+Enter breaks the line (the default). Off, Enter
   * breaks the line, and the surface sends from its own shortcut
   * (`onKeyDown`) or the button.
   */
  sendOnEnter?: boolean;
  /**
   * Called by Enter (with `sendOnEnter`) and by the send button, unless
   * `sendType` is `submit`, where the button submits the enclosing form.
   */
  onSend?: () => void;
  sendType?: "button" | "submit";
  /**
   * Whether the button may send. Defaults to some text being typed.
   */
  canSend?: boolean;
  /**
   * The send button spins.
   */
  sending?: boolean;
  /**
   * A turn runs: the send button becomes Stop, which calls `onStop`.
   */
  busy?: boolean;
  onStop?: () => void;
  /**
   * While `busy`, keep the Send button active beside Stop and route Enter to
   * `onSend` instead of queueing (used for live steering on running `Job`
   * sessions, #Q5598).
   */
  sendWhileBusy?: boolean;
  /**
   * While `busy`, pressing Enter or clicking the Queue button calls this
   * instead of being blocked (#Q5422).
   */
  onQueue?: () => void;
  /**
   * Whether a follow-up may be queued while `busy`. Defaults to non-empty text.
   */
  canQueue?: boolean;
  queueLabel?: string;
  /**
   * Controls rendered beside `+` on the left of the composer bar (#Q5422).
   */
  toolbarStart?: ReactNode;
  /**
   * On a phone, `toolbarStart` takes a line of its own above `+`, the mic and
   * Send: for controls too wide to share theirs and stay readable (#Q6865).
   */
  toolbarStartOwnLine?: boolean;
  sendLabel?: string;
  /**
   * Disables the send button whatever is typed: files still uploading, say.
   */
  sendDisabled?: boolean;
  /**
   * The send button's arrow. Defaults to an arrow up.
   */
  sendIcon?: ReactNode;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onBlur?: () => void;
  /**
   * The files waiting to be sent, drawn on top of the text when given.
   */
  attachments?: ReactNode;
  /**
   * Files picked from `+`, dropped on the input or (with `pasteFiles`)
   * pasted into it. Without it there is no `+`.
   */
  onFiles?: (files: File[]) => void;
  /**
   * A paste of files attaches them. Default true; off where the page
   * listens to every paste itself.
   */
  pasteFiles?: boolean;
  addLabel?: string;
  attachLabel?: string;
  /**
   * Beside the attach entry: `2/5`, say.
   */
  attachHint?: string;
  attachDisabled?: boolean;
  dictation?: ChatInputDictation;
  dictateLabel?: string;
  stopDictationLabel?: string;
  listeningLabel?: string;
  /**
   * `@` opens these, narrowed by what is typed; the handles in `handles`
   * (default: the candidates') are marked as they are typed.
   */
  mentions?: {
    candidates: ChatInputMention[];
    handles?: string[];
    label?: string;
    /**
     * Shown beside an option, in place of its label.
     */
    hint?: (candidate: ChatInputMention) => string | undefined;
  };
  /**
   * `/` at the start of an empty input opens these.
   */
  commands?: ChatInputCommand[];
  /**
   * `#` opens a debounced reference picker (quests, folios, epics) and
   * highlights `#Q<n>`, `#F<n>` and `#E<n>` inline in the backdrop (#Q5422).
   */
  references?: {
    search: (query: string) => Promise<ChatInputReference[]>;
    label?: string;
  };
  testIds?: ChatInputTestIds;
  /**
   * The textarea's height: `min-h-24` for a form's one field, say.
   */
  textareaClassName?: string;
  className?: string;
}

/**
 * The most a popup lists at once: typing narrows it.
 */
const MAX_OPTIONS = 8;

/**
 * Lore's one chat input (#Q5088), first drawn for Request Feedback (#Q4957)
 * and now the message box of the project rooms and the assistant too: a
 * rounded card holding the files waiting to be sent, a text that grows
 * with what is typed, and a bar with `+` (attach) on the left and the mic
 * (dictation) and the round send arrow on the right.
 *
 * Each surface keeps its own state and says what it offers: files, a mic,
 * `@` mentions (a popup and a highlight under the text, #Q4867), `/`
 * commands. A popup is the textarea's combobox: arrows move the active
 * option, Enter or Tab picks it, Escape closes, and focus never leaves the
 * text.
 */
const ChatInput = (props: ChatInputProps) => {
  const { tr } = useI18n();
  const listId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const caretAfter = useRef<number | undefined>(undefined);
  const [mention, setMention] = useState<
    { start: number; query: string } | undefined
  >(undefined);
  const [reference, setReference] = useState<
    { start: number; query: string } | undefined
  >(undefined);
  const [referenceResults, setReferenceResults] = useState<
    ChatInputReference[]
  >([]);
  const referenceSearchRef = useRef(props.references?.search);
  referenceSearchRef.current = props.references?.search;
  const [closedCommands, setClosedCommands] = useState<string | undefined>();
  const [active, setActive] = useState(0);
  const [dragging, setDragging] = useState(false);
  const ids = props.testIds ?? {};
  const value = props.value;

  const refQuery = reference?.query ?? "";
  const hasReferenceQuery = Boolean(reference && refQuery.length > 0);
  useEffect(() => {
    if (!hasReferenceQuery || !referenceSearchRef.current) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const search = referenceSearchRef.current;
      if (!search) return;
      void search(refQuery)
        .then((items) => {
          if (!cancelled) {
            setReferenceResults(items.slice(0, MAX_OPTIONS));
            setActive(0);
          }
        })
        .catch(() => {
          if (!cancelled) setReferenceResults([]);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hasReferenceQuery, refQuery]);

  // ---- popups ---------------------------------------------------------

  const mentionOptions =
    mention && props.mentions
      ? props.mentions.candidates
          .filter((candidate) => {
            const query = mention.query.toLowerCase();
            // The handle, or any word of the name, starts with it.
            return [candidate.handle, ...candidate.label.split(/\s+/)].some(
              (word) => word.toLowerCase().startsWith(query),
            );
          })
          .sort((a, b) => Number(!!b.first) - Number(!!a.first))
          .slice(0, MAX_OPTIONS)
      : [];

  // `/` and a word, alone in the input: the command menu. Escape closes it
  // for that text; typing on opens it again.
  const commandQuery = /^\/(\S*)$/.exec(value)?.[1];
  const commandOptions =
    props.commands && commandQuery !== undefined && closedCommands !== value
      ? props.commands
          .filter((it) =>
            it.name.toLowerCase().startsWith(commandQuery.toLowerCase()),
          )
          .slice(0, MAX_OPTIONS)
      : [];

  const referenceOptions = hasReferenceQuery ? referenceResults : [];

  const popup: "mentions" | "commands" | "references" | undefined =
    commandOptions.length > 0
      ? "commands"
      : mentionOptions.length > 0
        ? "mentions"
        : referenceOptions.length > 0
          ? "references"
          : undefined;
  const optionCount =
    popup === "commands"
      ? commandOptions.length
      : popup === "mentions"
        ? mentionOptions.length
        : referenceOptions.length;
  const optionId = (index: number) => `${listId}-option-${index}`;

  /**
   * Keeps the mention highlight under the text: the same scroll, and the
   * same width once the textarea shows a scrollbar.
   */
  const syncBackdrop = () => {
    const box = input.current;
    const under = backdrop.current;
    if (!box || !under) return;
    under.scrollTop = box.scrollTop;
    under.style.marginRight = `${box.offsetWidth - box.clientWidth}px`;
  };
  useLayoutEffect(syncBackdrop, [value]);

  // Put the caret after an inserted mention, once React has written it.
  useLayoutEffect(() => {
    const at = caretAfter.current;
    if (at === undefined || !input.current) return;
    caretAfter.current = undefined;
    input.current.setSelectionRange(at, at);
  }, [value]);

  /**
   * The `@word` or `#ref` the caret is in, if any.
   */
  const track = (text: string, caret: number) => {
    if (props.mentions) {
      const match = /(^|[\s(])@([\w.-]*)$/.exec(text.slice(0, caret));
      if (match) {
        const query = match[2] ?? "";
        setMention({ start: caret - query.length - 1, query });
        setReference(undefined);
        setActive(0);
        return;
      }
      setMention(undefined);
    }
    if (props.references) {
      const match = /(^|[\s(])#([\w-]*)$/.exec(text.slice(0, caret));
      if (match) {
        const query = match[2] ?? "";
        setReference({ start: caret - query.length - 1, query });
        setActive(0);
        return;
      }
      setReference(undefined);
    }
  };

  const pickMention = (candidate: ChatInputMention) => {
    if (!mention) return;
    const end = mention.start + 1 + mention.query.length;
    const inserted = `@${candidate.handle} `;
    props.onValueChange(
      value.slice(0, mention.start) + inserted + value.slice(end),
    );
    caretAfter.current = mention.start + inserted.length;
    setMention(undefined);
  };

  const pickReference = (item: ChatInputReference) => {
    if (!reference) return;
    const end = reference.start + 1 + reference.query.length;
    const inserted = `#${item.ref} `;
    props.onValueChange(
      value.slice(0, reference.start) + inserted + value.slice(end),
    );
    caretAfter.current = reference.start + inserted.length;
    setReference(undefined);
  };

  const runCommand = (command: ChatInputCommand) => {
    setActive(0);
    if (command.insert !== undefined) {
      props.onValueChange(command.insert);
      caretAfter.current = command.insert.length;
      return;
    }
    props.onValueChange("");
    command.run?.();
  };

  const pick = (index: number) => {
    if (popup === "commands") {
      const command = commandOptions[index] ?? commandOptions[0];
      if (command) runCommand(command);
    } else if (popup === "mentions") {
      const candidate = mentionOptions[index] ?? mentionOptions[0];
      if (candidate) pickMention(candidate);
    } else if (popup === "references") {
      const item = referenceOptions[index] ?? referenceOptions[0];
      if (item) pickReference(item);
    }
  };

  const canSend = props.canSend ?? value.trim().length > 0;
  const canQueue = props.canQueue ?? value.trim().length > 0;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (popup) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((index) => (index + step + optionCount) % optionCount);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(active);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (popup === "commands") setClosedCommands(value);
        setMention(undefined);
        setReference(undefined);
        return;
      }
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      props.sendOnEnter !== false
    ) {
      event.preventDefault();
      if (props.busy) {
        if (props.sendWhileBusy) {
          if (canSend) props.onSend?.();
        } else if (props.onQueue && canQueue) {
          props.onQueue();
        }
      } else if (canSend) {
        props.onSend?.();
      }
      return;
    }
    props.onKeyDown?.(event);
  };

  // ---- the parts ------------------------------------------------------

  const attachLabel = props.attachLabel ?? tr("chatInput.attach");
  const addLabel = props.addLabel ?? tr("chatInput.add");
  const dictateLabel = props.dictateLabel ?? tr("chatInput.dictate");
  const stopDictationLabel =
    props.stopDictationLabel ?? tr("chatInput.stopDictation");
  const sendLabel = props.sendLabel ?? tr("chatInput.send");
  const dictation = props.dictation;

  const popupList = popup && (
    <div
      id={listId}
      role="listbox"
      aria-label={
        popup === "commands"
          ? tr("chatInput.commands")
          : popup === "mentions"
            ? (props.mentions?.label ?? tr("chatInput.mentions"))
            : (props.references?.label ?? "References")
      }
      data-testid={
        popup === "commands"
          ? ids.commands
          : popup === "mentions"
            ? ids.mentions
            : ids.references
      }
      className="bg-popover text-popover-foreground absolute bottom-full left-3 z-10 mb-1 w-72 max-w-[calc(100%-1.5rem)] overflow-hidden rounded-md border p-1 shadow-md"
    >
      {popup === "commands"
        ? commandOptions.map((command, index) => (
            <div
              key={command.name}
              id={optionId(index)}
              role="option"
              tabIndex={-1}
              data-command={command.name}
              aria-selected={index === active}
              onMouseDown={(event) => {
                event.preventDefault();
                runCommand(command);
              }}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                index === active && "bg-hover text-foreground",
              )}
            >
              <span className="font-medium">/{command.name}</span>
              <span
                className={cn(
                  "truncate text-xs",
                  // The hover fill under the active option leaves muted
                  // text below the contrast threshold (#Q5782).
                  index === active
                    ? "text-foreground"
                    : "text-muted-foreground",
                )}
              >
                {command.description}
              </span>
            </div>
          ))
        : popup === "mentions"
          ? mentionOptions.map((candidate, index) => (
              <div
                key={candidate.handle}
                id={optionId(index)}
                role="option"
                tabIndex={-1}
                data-handle={candidate.handle}
                aria-selected={index === active}
                // Picked on mouse down, before the input loses focus.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pickMention(candidate);
                }}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                  index === active && "bg-hover text-foreground",
                )}
              >
                {candidate.icon}
                <span className="font-medium">@{candidate.handle}</span>
                <span
                  className={cn(
                    "truncate text-xs",
                    // The hover fill under the active option leaves muted
                    // text below the contrast threshold (#Q5782).
                    index === active
                      ? "text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {props.mentions?.hint?.(candidate) ?? candidate.label}
                </span>
              </div>
            ))
          : referenceOptions.map((item, index) => (
              <div
                key={item.ref}
                id={optionId(index)}
                role="option"
                tabIndex={-1}
                data-ref={item.ref}
                aria-selected={index === active}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pickReference(item);
                }}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                  index === active && "bg-hover text-foreground",
                )}
              >
                <span className="font-mono text-xs font-medium">
                  #{item.ref}
                </span>
                <span
                  className={cn(
                    "truncate text-xs",
                    // The hover fill under the active option leaves muted
                    // text below the contrast threshold (#Q5782).
                    index === active
                      ? "text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {item.title}
                </span>
              </div>
            ))}
    </div>
  );

  const textareaClass =
    "relative max-h-60 resize-none rounded-none border-0 bg-transparent px-3.5 pt-3 pb-2 text-base leading-[22px] shadow-none focus-visible:ring-0 md:text-sm dark:bg-transparent max-md:placeholder:truncate";

  return (
    <div
      data-testid={ids.root}
      onDragOver={(event) => {
        if (
          !props.onFiles ||
          props.attachDisabled ||
          props.disabled ||
          !event.dataTransfer.types.includes("Files")
        )
          return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        setDragging(false);
        if (
          !props.onFiles ||
          props.attachDisabled ||
          props.disabled ||
          event.dataTransfer.files.length === 0
        )
          return;
        event.preventDefault();
        props.onFiles([...event.dataTransfer.files]);
      }}
      className={cn(
        "border-border bg-card dark:bg-input/20 focus-within:border-ring focus-within:ring-ring/30 relative flex flex-col rounded-2xl border shadow-xs transition-colors focus-within:ring-2",
        dragging && "ring-primary border-primary ring-2",
        props.disabled && "bg-muted/50",
        props.className,
      )}
    >
      {popupList}
      {props.attachments}

      <div className="relative flex min-w-0">
        {(props.mentions || props.references) && (
          <ChatInputHighlight
            value={value}
            handles={
              props.mentions
                ? (props.mentions.handles ??
                  props.mentions.candidates.map((it) => it.handle))
                : []
            }
            highlightReferences={Boolean(props.references)}
            backdrop={backdrop}
            className="px-3.5 pt-3 pb-2 leading-[22px]"
          />
        )}
        <Textarea
          ref={input}
          name={props.name}
          data-testid={ids.input}
          role={
            props.mentions || props.commands || props.references
              ? "combobox"
              : undefined
          }
          aria-label={props.label}
          aria-autocomplete={
            props.mentions || props.commands || props.references
              ? "list"
              : undefined
          }
          aria-expanded={
            props.mentions || props.commands || props.references
              ? Boolean(popup)
              : undefined
          }
          aria-controls={popup ? listId : undefined}
          aria-activedescendant={popup ? optionId(active) : undefined}
          aria-invalid={props.invalid ? true : undefined}
          placeholder={props.placeholder}
          maxLength={props.maxLength}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the surface asks for it: a page whose one field this is
          autoFocus={props.autoFocus}
          disabled={props.disabled}
          rows={1}
          enterKeyHint={props.sendOnEnter === false ? "enter" : "send"}
          value={value}
          onChange={(event) => {
            props.onValueChange(event.target.value);
            track(event.target.value, event.target.selectionStart);
          }}
          onSelect={(event) =>
            track(event.currentTarget.value, event.currentTarget.selectionStart)
          }
          onBlur={() => {
            setMention(undefined);
            setReference(undefined);
            props.onBlur?.();
          }}
          onPaste={(event) => {
            if (
              !props.onFiles ||
              props.pasteFiles === false ||
              props.attachDisabled ||
              props.disabled
            )
              return;
            const files = [...event.clipboardData.files];
            if (files.length === 0) return;
            event.preventDefault();
            props.onFiles(files);
          }}
          onKeyDown={onKeyDown}
          onScroll={syncBackdrop}
          className={cn(textareaClass, props.textareaClassName ?? "min-h-11")}
        />
      </div>

      {dictation?.listening && (
        <div
          role="status"
          aria-live="polite"
          data-testid={ids.dictationStatus}
          className="text-muted-foreground mx-3.5 mb-1 flex items-center gap-2 text-xs italic"
        >
          <span
            className="bg-danger size-1.5 shrink-0 animate-pulse rounded-full"
            aria-hidden="true"
          />
          <span className="truncate">
            {dictation.interim ||
              props.listeningLabel ||
              tr("chatInput.listening")}
          </span>
        </div>
      )}

      <div
        className={cn(
          "flex items-center justify-between gap-2 px-2.5 pt-1 pb-2.5",
          props.toolbarStartOwnLine && "max-sm:flex-wrap max-sm:gap-y-1",
        )}
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-1.5",
            // Its children join the bar, where the controls take a whole line.
            props.toolbarStartOwnLine && "max-sm:contents",
          )}
        >
          {props.onFiles && (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                data-testid={ids.fileInput}
                disabled={props.attachDisabled}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = "";
                  if (files.length > 0) props.onFiles?.(files);
                }}
              />
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="minimal"
                      size="icon-sm"
                      className="text-muted-foreground hover:text-foreground rounded-full"
                      aria-label={addLabel}
                      data-testid={ids.add}
                    />
                  }
                >
                  <Plus className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  side="top"
                  className="min-w-44"
                >
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{addLabel}</DropdownMenuLabel>
                    <DropdownMenuItem
                      disabled={props.attachDisabled}
                      onClick={() => picker.current?.click()}
                      data-testid={ids.addFiles}
                    >
                      <Paperclip className="size-4" />
                      <span className="flex-1">{attachLabel}</span>
                      {props.attachHint && (
                        <span className="text-muted-foreground text-xs">
                          {props.attachHint}
                        </span>
                      )}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
          {props.toolbarStartOwnLine ? (
            <div className="flex min-w-0 max-sm:order-first max-sm:basis-full">
              {props.toolbarStart}
            </div>
          ) : (
            props.toolbarStart
          )}
        </div>

        <div
          className={cn(
            "flex items-center gap-1.5",
            props.toolbarStartOwnLine && "max-sm:ml-auto",
          )}
        >
          {dictation?.supported && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant={dictation.listening ? "solid" : "minimal"}
                    intent={dictation.listening ? "danger" : undefined}
                    size="icon-sm"
                    className={
                      dictation.listening
                        ? "rounded-full"
                        : "text-muted-foreground hover:text-foreground rounded-full"
                    }
                    disabled={props.sending || props.disabled}
                    aria-pressed={dictation.listening}
                    aria-label={
                      dictation.listening ? stopDictationLabel : dictateLabel
                    }
                    data-testid={ids.dictate}
                    onClick={dictation.toggle}
                  />
                }
              >
                {dictation.listening ? (
                  <span
                    className="flex items-center gap-[3px]"
                    aria-hidden="true"
                  >
                    <span className="h-2 w-[2.5px] animate-pulse rounded-full bg-current" />
                    <span className="h-3 w-[2.5px] animate-pulse rounded-full bg-current [animation-delay:150ms]" />
                    <span className="h-2 w-[2.5px] animate-pulse rounded-full bg-current [animation-delay:300ms]" />
                  </span>
                ) : (
                  <Mic className="size-4" />
                )}
              </TooltipTrigger>
              <TooltipContent>
                {dictation.listening ? stopDictationLabel : dictateLabel}
              </TooltipContent>
            </Tooltip>
          )}

          {props.busy && props.onStop ? (
            <>
              {props.sendWhileBusy ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type={props.sendType ?? "button"}
                        size="icon-sm"
                        className="rounded-full"
                        disabled={
                          props.sendDisabled ??
                          (props.sendType === "submit"
                            ? false
                            : !canSend || props.disabled)
                        }
                        loading={props.sending}
                        aria-label={sendLabel}
                        data-testid={ids.send}
                        onClick={
                          props.sendType === "submit"
                            ? undefined
                            : () => {
                                if (canSend) props.onSend?.();
                              }
                        }
                      />
                    }
                  >
                    {props.sendIcon ?? <ArrowUp className="size-4" />}
                  </TooltipTrigger>
                  <TooltipContent>{sendLabel}</TooltipContent>
                </Tooltip>
              ) : (
                props.onQueue && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="minimal"
                          className="rounded-full"
                          disabled={!canQueue || props.disabled}
                          aria-label={props.queueLabel ?? "Queue follow-up"}
                          data-testid={ids.queue}
                          onClick={() => {
                            if (canQueue) props.onQueue?.();
                          }}
                        />
                      }
                    >
                      <CornerDownLeft className="size-3.5" />
                    </TooltipTrigger>
                    <TooltipContent>
                      {props.queueLabel ?? "Queue follow-up"}
                    </TooltipContent>
                  </Tooltip>
                )
              )}
              <Button
                type="button"
                size="icon-sm"
                variant="outlined"
                className="rounded-full"
                aria-label={tr("chatInput.stop")}
                data-testid={ids.stop}
                onClick={() => props.onStop?.()}
              >
                <Square className="size-3 fill-current" />
              </Button>
            </>
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type={props.sendType ?? "button"}
                    size="icon-sm"
                    className="rounded-full"
                    disabled={
                      props.sendDisabled ??
                      (props.sendType === "submit"
                        ? false
                        : !canSend || props.disabled)
                    }
                    loading={props.sending}
                    aria-label={sendLabel}
                    data-testid={ids.send}
                    onClick={
                      props.sendType === "submit"
                        ? undefined
                        : () => {
                            if (canSend) props.onSend?.();
                          }
                    }
                  />
                }
              >
                {props.sendIcon ?? <ArrowUp className="size-4" />}
              </TooltipTrigger>
              <TooltipContent>{sendLabel}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
};

export default ChatInput;
