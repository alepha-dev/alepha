import { useI18n } from "alepha/react/i18n";
import { FileText, Pencil, Plug, Terminal, Wrench } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

import { cn } from "../core/utils.ts";
import { MarkdownView } from "../markdown/MarkdownView.tsx";
import type { AiChatToolStep, AiChatToolStepKind } from "./AiChatToolTrace.tsx";

export interface AiChatToolStepDetailsProps {
  step: AiChatToolStep;
  /**
   * The step's words, shown when it has no `detail`.
   */
  label: string;
  /**
   * Link to the full job transcript when a step's preview was omitted past
   * the per-message preview budget (#E223, #F1611).
   */
  jobUrl?: string;
  /**
   * Opens the drawer when focused from an external anchor (e.g. Touched tab).
   */
  defaultOpen?: boolean;
  /**
   * Optional rich renderer for a completed write step's `summary` (e.g. `#Q42`).
   */
  renderContent?: (content: string) => ReactNode;
  /**
   * Draws the step's `detail` in place of its text, as `AiChatToolTrace`'s
   * `renderToolDetail`.
   */
  renderDetail?: (step: AiChatToolStep) => ReactNode;
}

const STEP_KIND_ICONS: Record<AiChatToolStepKind, typeof Wrench> = {
  read: FileText,
  shell: Terminal,
  mcp: Plug,
  edit: Pencil,
  other: Wrench,
};

/**
 * Formats a per-step duration in milliseconds into a compact human label.
 */
export const formatStepDuration = (ms: number): string => {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) {
    return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
};

/**
 * A step that carries its input, preview/result, or a job-transcript fallback:
 * its line opens on them, the result folded under it and marked when the call
 * failed or was truncated.
 */
export const AiChatToolStepDetails = (props: AiChatToolStepDetailsProps) => {
  const { tr } = useI18n();
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const KindIcon = props.step.kind
    ? STEP_KIND_ICONS[props.step.kind]
    : undefined;
  const detail = props.step.detail
    ? props.renderDetail?.(props.step)
    : undefined;
  const resolvedJobUrl = props.step.jobUrl ?? props.jobUrl;
  // The done line repeats nothing the line already shows: a shell step's
  // summary is often its command, which is the line's detail too.
  // Either side may be cut short ("…" or "..."): one that starts the
  // other says the same thing.
  const plain = (text: string | undefined) =>
    (text ?? "")
      .replace(/[`*_]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/(…|\.\.\.)$/, "")
      .trim();
  const shown = plain(props.step.detail ?? props.label);
  const said = plain(props.step.summary);
  const summary =
    said && !shown.startsWith(said) && !said.startsWith(shown)
      ? props.step.summary
      : undefined;

  useEffect(() => {
    if (props.defaultOpen && detailsRef.current) {
      detailsRef.current.open = true;
    }
  }, [props.defaultOpen]);

  return (
    <details
      ref={detailsRef}
      open={props.defaultOpen}
      className="min-w-0 flex-1"
      data-testid="ai-chat-tool-details"
    >
      <summary className="flex min-w-0 cursor-pointer items-center gap-1.5">
        {KindIcon && (
          <KindIcon
            className="text-muted-foreground size-3 shrink-0"
            aria-hidden="true"
            data-testid={`ai-chat-tool-kind-${props.step.kind}`}
          />
        )}
        <code className="bg-muted rounded px-1 font-mono text-[10px]">
          {props.step.name}
        </code>
        <span className="min-w-0 flex-1 truncate">
          {detail ?? props.step.detail ?? props.label}
        </span>
        {props.step.state === "done" && summary && (
          <div
            data-testid="ai-chat-tool-done-line"
            className="max-w-1/2 min-w-0 shrink truncate leading-normal [&_*]:truncate [&_*]:text-xs! [&_p]:m-0"
          >
            {props.renderContent ? (
              props.renderContent(summary)
            ) : (
              <MarkdownView content={summary} />
            )}
          </div>
        )}
        {props.step.state === "failed" && (
          <span
            data-testid="ai-chat-tool-failed-badge"
            className="text-danger-text shrink-0 text-[11px] font-medium"
          >
            {tr("ai.chat.failedBadge", { default: "Failed" })}
          </span>
        )}
        {props.step.durationMs !== undefined && (
          <span
            data-testid="ai-chat-tool-duration"
            className="text-muted-foreground shrink-0 font-mono text-[10px]"
          >
            {formatStepDuration(props.step.durationMs)}
          </span>
        )}
      </summary>
      {props.step.input !== undefined && (
        <pre className="bg-muted mt-1 max-h-64 overflow-auto rounded p-2 font-mono text-[11px] break-words whitespace-pre-wrap">
          {props.step.input}
        </pre>
      )}
      {props.step.result !== undefined && (
        <pre
          className={cn(
            "bg-muted mt-1 max-h-64 overflow-auto rounded p-2 font-mono text-[11px] break-words whitespace-pre-wrap",
            props.step.state === "failed" && "border-danger/40 border-s-2",
          )}
        >
          {props.step.result}
        </pre>
      )}
      {props.step.previewTruncated && (
        <div
          data-testid="ai-chat-tool-truncated"
          className="text-muted-foreground mt-1 flex items-center gap-2 text-[11px]"
        >
          <span>Output truncated</span>
          {resolvedJobUrl && (
            <a
              href={resolvedJobUrl}
              data-testid="ai-chat-tool-job-link"
              className="text-primary underline underline-offset-2"
            >
              View full transcript
            </a>
          )}
        </div>
      )}
      {props.step.input === undefined &&
        props.step.result === undefined &&
        resolvedJobUrl && (
          <div className="text-muted-foreground mt-1 text-[11px]">
            <a
              href={resolvedJobUrl}
              data-testid="ai-chat-tool-job-link"
              className="text-primary underline underline-offset-2"
            >
              View step in job transcript
            </a>
          </div>
        )}
    </details>
  );
};
