import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  Ban,
  Check,
  ChevronRight,
  FileText,
  Pencil,
  Plug,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { Spinner } from "../core/Spinner.tsx";
import { cn } from "../core/utils.ts";
import { MarkdownView } from "../markdown/MarkdownView.tsx";
import type { AiChatToolLabel } from "./AiChatMessage.tsx";
import type { AiChatContentRenderer } from "./AiChatPanel.tsx";
import {
  AiChatToolStepDetails,
  formatStepDuration,
} from "./AiChatToolStepDetails.tsx";

export type AiChatToolStepKind = "read" | "shell" | "mcp" | "edit" | "other";

export interface AiChatToolTraceProps {
  /**
   * The calls of one run of tools, in order. A `running` one is the call in
   * flight: the line names it after the summary of the calls that ended.
   */
  tools: ReadonlyArray<AiChatToolStep>;
  /**
   * The turn this run belongs to is still working, between two calls: the
   * line keeps its place and says "Thinking…" where the call in flight
   * would be named, so the thread neither grows nor shrinks a row as each
   * call starts and ends.
   */
  busy?: boolean;
  /**
   * What a `busy` turn does while no call is in flight, in place of
   * "Thinking…".
   */
  busyLabel?: string;
  /**
   * ISO timestamp when this turn started, for the live elapsed timer and
   * completed turn duration (#Q5419).
   */
  startedAt?: string;
  /**
   * ISO timestamp when this turn finished (#Q5419).
   */
  finishedAt?: string;
  /**
   * Link to the backing job transcript when a step's preview was omitted past
   * the per-message budget (#Q5419). Gated by the caller on `machine:read`.
   */
  jobUrl?: string;
  /**
   * When set and matching a step's `id` in `tools`, expands the trace, opens
   * that step's `<details>`, and scrolls the step into view (#Q5419, #Q5421).
   */
  focusedStepId?: string;
  /**
   * The words of one step, as `AiChat`'s `toolLabel`.
   */
  label?: AiChatToolLabel;
  /**
   * The words of the folded line once nothing runs, such as "Read 2 quests,
   * 1 folio". Return undefined to keep the default.
   */
  summary?: AiChatToolSummary;
  /**
   * Open on mount: an agent job's transcript shows its calls unfolded.
   */
  defaultOpen?: boolean;
  /**
   * Draws a step's `summary`, as `AiChat`'s `renderContent` draws a reply,
   * so a reference in it is a link. Default: markdown.
   */
  renderContent?: AiChatContentRenderer;
  /**
   * Optional domain-specific extra UI anchored to a tool step (for example an
   * expandable child job card). Rendered directly below the step when the trace
   * is open, and below the summary row when folded, in the column of the
   * thread's messages. `folded` says which: an extra worth seeing only beside
   * its step returns nothing while folded, so a long run stays one line.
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
   * Drawn on the line while the run works, in place of the default spinner:
   * an app's own mark. Give it a spinner's size (`size-3.5`), and hide it
   * from assistive tech, since the line already says what happens.
   */
  spinner?: ReactNode;
}

/**
 * Where `renderToolExtra` draws: under the folded line, or beside its step.
 */
export interface AiChatToolExtraContext {
  folded: boolean;
}

/**
 * One tool call of a run, as the trace shows it.
 */
export interface AiChatToolStep {
  id?: string;
  name: string;
  state: "running" | "done" | "failed" | "denied";
  /**
   * The call was answered and its work goes on in the background: while it
   * is `running`, the turn does something else.
   */
  background?: boolean;
  kind?: AiChatToolStepKind;
  /**
   * The short of the call's input (a command, a path with optional `#L` range,
   * or an MCP tool target), shown beside its name.
   */
  detail?: string;
  /**
   * The call's full input and its result/preview: the step opens on them.
   */
  input?: string;
  result?: string;
  startedAt?: string;
  durationMs?: number;
  previewTruncated?: boolean;
  jobUrl?: string;
  /**
   * What a call that succeeded wrote, such as "INV-12": the server's line
   * for it (`$ai`'s `summarize`). Once the trace is open, the step reads
   * as its label then this ("Created an invoice INV-12") in place of its
   * tool name; folded, the trace is its one line.
   */
  summary?: string;
  /**
   * The app's own payload for the call (`AiChatItem.card`), passed through
   * untouched: a `summary` or a `renderToolExtra` reads it.
   */
  card?: unknown;
}

/**
 * The folded line of a run of tool calls: `AiChat`'s `toolSummary`.
 */
export type AiChatToolSummary = (
  tools: ReadonlyArray<AiChatToolStep>,
) => string | undefined;

const KIND_ICONS: Record<AiChatToolStepKind, typeof Wrench> = {
  read: FileText,
  shell: Terminal,
  mcp: Plug,
  edit: Pencil,
  other: Wrench,
};

/**
 * What appears on the working line fades in, at once under reduced motion.
 */
const EASE_IN = "animate-in fade-in duration-300 motion-reduce:animate-none";

const formatTurnElapsed = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
};

/**
 * A run of tool calls as one line that opens on every step: "Used 4 tools",
 * or the app's own summary. Folded, nothing shows under that line; open,
 * each step shows once. While a call runs, or the turn is still `busy`,
 * the same line carries a spinner (or the app's own, `spinner`), what happens now (the call in flight,
 * or "Thinking…"), and a live elapsed timer when `startedAt` is provided.
 * The AI chat and Lore's chat rooms both draw their tool calls with it.
 */
export const AiChatToolTrace = (props: AiChatToolTraceProps) => {
  const { tr } = useI18n();
  const dateTime = useInject(DateTimeProvider);
  const [open, setOpen] = useState(props.defaultOpen ?? false);
  const [nowMs, setNowMs] = useState(() => dateTime.nowMillis());
  const listRef = useRef<HTMLOListElement>(null);
  const listId = useId();

  const running = props.tools.findLast(
    (step) => step.state === "running" && !step.background,
  );
  const inBackground = props.tools.filter(
    (step) => step.state === "running" && step.background,
  ).length;
  const working = Boolean(running) || inBackground > 0 || Boolean(props.busy);
  // Seen at work here: only then does its icon ease in as the run ends, so
  // a thread that opens on past runs does not fade each of them in.
  const [worked, setWorked] = useState(working);
  if (working && !worked) setWorked(true);

  const startedMs = props.startedAt ? Date.parse(props.startedAt) : Number.NaN;
  const finishedMs = props.finishedAt
    ? Date.parse(props.finishedAt)
    : Number.NaN;
  const hasStart = Number.isFinite(startedMs);

  // One 1-second timer per trace while working and `startedAt` is known.
  useEffect(() => {
    if (!working || !hasStart) return;
    const timer = dateTime.createInterval(
      () => {
        setNowMs(dateTime.nowMillis());
      },
      [1, "seconds"],
      true,
    );
    return () => dateTime.clearInterval(timer);
  }, [working, hasStart, dateTime]);

  // Expand trace and scroll target step into view when focusedStepId matches.
  const hasFocusedStep = Boolean(
    props.focusedStepId &&
    props.tools.some((step) => step.id === props.focusedStepId),
  );
  const [dismissedFocus, setDismissedFocus] = useState<string | undefined>();
  const isOpen =
    open || (hasFocusedStep && dismissedFocus !== props.focusedStepId);

  useEffect(() => {
    if (!hasFocusedStep || !props.focusedStepId) return;
    const frame = requestAnimationFrame(() => {
      const target = listRef.current?.querySelector<HTMLElement>(
        `[data-step-id="${CSS.escape(props.focusedStepId!)}"]`,
      );
      target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [hasFocusedStep, props.focusedStepId]);

  if (props.tools.length === 0) {
    return null;
  }

  const labelOf = (step: AiChatToolStep) =>
    props.label?.(step.name, step.state) ??
    (step.state === "running"
      ? tr("ai.chat.running", { default: "Running $1", args: [step.name] })
      : step.state === "denied"
        ? tr("ai.chat.toolDenied", {
            default: "$1 cancelled",
            args: [step.name],
          })
        : step.state === "failed"
          ? tr("ai.chat.toolFailed", {
              default: "$1 failed",
              args: [step.name],
            })
          : tr("ai.chat.toolDone", { default: "Ran $1", args: [step.name] }));

  const summaryOf = (tools: ReadonlyArray<AiChatToolStep>) => {
    const custom = props.summary?.(tools);
    if (custom !== undefined) return custom;
    if (tools.length === 1) return labelOf(tools[0]);
    const base = tr("ai.chat.toolsUsed", {
      default: "Used $1 tools",
      args: [String(tools.length)],
    });
    const failedCount = tools.filter((step) => step.state === "failed").length;
    if (failedCount === 0) return base;
    return tr("ai.chat.toolsUsedWithFailed", {
      default: "$1, $2 failed",
      args: [base, String(failedCount)],
    });
  };
  // While the turn works, the line sums the calls that ended and names
  // what happens now beside it, in the same row (#Q5215).
  const ended = working
    ? props.tools.filter((step) => step.state !== "running")
    : props.tools;
  const line = ended.length > 0 ? summaryOf(ended) : undefined;
  const activity = working
    ? running
      ? labelOf(running)
      : props.busy
        ? (props.busyLabel ?? tr("ai.chat.thinking", { default: "Thinking…" }))
        : tr("ai.chat.inBackground", {
            default: "Running $1 in background",
            args: [String(inBackground)],
          })
    : undefined;

  const elapsedLabel = hasStart
    ? working
      ? formatTurnElapsed(nowMs - startedMs)
      : Number.isFinite(finishedMs)
        ? formatTurnElapsed(finishedMs - startedMs)
        : undefined
    : undefined;

  const foldedExtras =
    !isOpen && props.renderToolExtra
      ? props.tools
          .map((step, index) => ({
            key: step.id ?? `${step.name}-${index}`,
            node: props.renderToolExtra?.(step, { folded: true }),
          }))
          .filter((entry) => entry.node !== null && entry.node !== undefined)
      : [];

  return (
    <div data-testid="ai-chat-tool-trace">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={listId}
        onClick={() => {
          if (isOpen && hasFocusedStep && props.focusedStepId) {
            setDismissedFocus(props.focusedStepId);
            setOpen(false);
          } else {
            setOpen((value) => !value);
          }
        }}
        className="text-muted-foreground hover:text-foreground mx-0.5 flex items-center gap-1.5 rounded text-start text-xs"
      >
        {working ? (
          (props.spinner ?? <Spinner className="size-3.5 shrink-0" />)
        ) : (
          <Wrench
            className={cn("size-3.5 shrink-0", worked && EASE_IN)}
            aria-hidden="true"
          />
        )}
        {line !== undefined && (
          <span data-testid="ai-chat-tool-trace-line">{line}</span>
        )}
        {activity !== undefined && (
          <span
            data-testid="ai-chat-tool-trace-activity"
            aria-live="polite"
            className="flex items-center gap-1.5"
          >
            {line !== undefined && <span aria-hidden="true">·</span>}
            {/* Keyed by its words, so each new activity eases in. */}
            <span
              key={activity}
              className={cn(EASE_IN, "slide-in-from-bottom-1")}
            >
              {activity}
            </span>
          </span>
        )}
        {elapsedLabel !== undefined && (
          <span
            data-testid="ai-chat-tool-trace-elapsed"
            className="text-muted-foreground flex items-center gap-1.5 font-mono text-[11px]"
          >
            <span aria-hidden="true">·</span>
            {elapsedLabel}
          </span>
        )}
        <ChevronRight
          className={cn(
            "size-3 shrink-0 transition-transform rtl:-scale-x-100",
            isOpen && "rotate-90",
          )}
          aria-hidden="true"
        />
      </button>
      {!isOpen && foldedExtras.length > 0 && (
        <div
          data-testid="ai-chat-tool-trace-extras"
          className="me-4 mt-1.5 flex max-w-[calc(100%-1rem)] min-w-0 flex-col gap-1.5"
        >
          {foldedExtras.map((entry) => (
            <div key={entry.key}>{entry.node}</div>
          ))}
        </div>
      )}
      {isOpen && (
        <ol
          ref={listRef}
          id={listId}
          data-testid="ai-chat-tool-trace-steps"
          className="text-muted-foreground ms-2 mt-1 mb-1 flex flex-col gap-0.5 border-s ps-3 text-xs"
        >
          {props.tools.map((step, index) => {
            const stepJobUrl = step.jobUrl ?? props.jobUrl;
            const hasDrawer =
              step.input !== undefined ||
              step.result !== undefined ||
              (step.kind !== undefined &&
                step.state !== "running" &&
                Boolean(stepJobUrl));
            const KindIcon = step.kind ? KIND_ICONS[step.kind] : undefined;
            const isFocused = Boolean(
              props.focusedStepId && step.id === props.focusedStepId,
            );
            const detail = step.detail
              ? props.renderToolDetail?.(step)
              : undefined;
            const extra = props.renderToolExtra?.(step, { folded: false });
            const stepBody = hasDrawer ? (
              <AiChatToolStepDetails
                step={step}
                label={labelOf(step)}
                jobUrl={stepJobUrl}
                defaultOpen={isFocused}
                renderContent={props.renderContent}
                renderDetail={props.renderToolDetail}
              />
            ) : step.state === "done" && step.summary ? (
              <div
                data-testid="ai-chat-tool-done-line"
                className="flex min-w-0 flex-1 items-center gap-1.5"
              >
                <span className="shrink-0">{labelOf(step)}</span>
                {/* The app's renderer draws a reply's size: the line keeps
                    its own. One line, whatever its length (#Q5933): the
                    whole of it is in the title. */}
                <div
                  className="min-w-0 flex-1 truncate leading-normal [&_*]:truncate [&_*]:text-xs! [&_p]:m-0"
                  title={step.summary.replaceAll("`", "")}
                >
                  {props.renderContent ? (
                    props.renderContent(step.summary)
                  ) : (
                    <MarkdownView content={step.summary} />
                  )}
                </div>
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {KindIcon && (
                  <KindIcon
                    className="text-muted-foreground size-3 shrink-0"
                    aria-hidden="true"
                    data-testid={`ai-chat-tool-kind-${step.kind}`}
                  />
                )}
                <span className="shrink-0">{labelOf(step)}</span>
                {detail ? (
                  <span className="min-w-0 flex-1">{detail}</span>
                ) : step.detail ? (
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                    {step.detail}
                  </span>
                ) : (
                  <code className="bg-muted rounded px-1 font-mono text-[10px]">
                    {step.name}
                  </code>
                )}
                {step.background && step.state === "running" && (
                  <span
                    data-testid="ai-chat-tool-background"
                    className="shrink-0 text-[11px]"
                  >
                    {tr("ai.chat.background", { default: "Background" })}
                  </span>
                )}
                {step.state === "failed" && (
                  <span
                    data-testid="ai-chat-tool-failed-badge"
                    className="text-danger-text shrink-0 text-[11px] font-medium"
                  >
                    {tr("ai.chat.failedBadge", { default: "Failed" })}
                  </span>
                )}
                {step.durationMs !== undefined && (
                  <span
                    data-testid="ai-chat-tool-duration"
                    className="text-muted-foreground shrink-0 font-mono text-[10px]"
                  >
                    {formatStepDuration(step.durationMs)}
                  </span>
                )}
              </div>
            );
            return (
              <li
                key={step.id ?? `${step.name}-${index}`}
                data-testid="ai-chat-tool"
                data-step-id={step.id}
                className={cn(
                  "flex items-start gap-1.5",
                  isFocused && "bg-hover rounded px-1",
                )}
              >
                <span className="mt-0.5 flex shrink-0 items-center">
                  {step.state === "running" ? (
                    <Spinner className="size-3 shrink-0" />
                  ) : step.state === "denied" ? (
                    <Ban className="size-3 shrink-0" aria-hidden="true" />
                  ) : step.state === "failed" ? (
                    <X
                      className="text-danger-text size-3 shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <Check
                      className="text-success-text size-3 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                </span>
                {extra ? (
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    {stepBody}
                    <div data-testid="ai-chat-tool-extra">{extra}</div>
                  </div>
                ) : (
                  stepBody
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
};
