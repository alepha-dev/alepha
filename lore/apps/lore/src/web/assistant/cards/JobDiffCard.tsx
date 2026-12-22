import { cn } from "@alepha/ui";
import { highlightLanguageOf, highlightLines } from "@alepha/ui/markdown";
import { FileIcon } from "@lore/build/web";
import type { TraceEditCard } from "@lore/core/schemas";
import { isPlainLeftClick } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";

import { JobCardFormat } from "./JobCardFormat.ts";
import { JobDiff, type JobDiffFile } from "./JobDiff.ts";
import { type JobStepsSource, useJobStepsFull } from "./useJobStepsFull.ts";

export interface JobDiffCardProps {
  file: JobDiffFile;
  /**
   * Opened on its body: the latest file of its run of tools. The others
   * are one collapsed line with their counts.
   */
  defaultOpen: boolean;
  /**
   * The file in the code view, on the job's branch.
   */
  openHref?: string;
  /**
   * Opens it beside the conversation instead, on a plain click.
   */
  onOpen?: () => void;
  /**
   * Where the steps of a diff whose text was cut are read whole (#Q5878).
   */
  full?: JobStepsSource;
  /**
   * The step's counts are unknown (its card was past the budget).
   */
  noCounts?: boolean;
}

/**
 * One file a job changed (#E245, #Q5766): its path, a "new" or "rewritten"
 * pill, `+N -M`, an Open link, then a unified diff of the first lines, the
 * rest behind "N more lines".
 */
const JobDiffCard = (props: JobDiffCardProps) => {
  const { tr } = useI18n();
  const whole = useJobStepsFull(props.full);
  // The diff read back whole, once asked (#Q5878): every line shown.
  const fullFile = useMemo(() => {
    const cards: TraceEditCard[] = (whole.steps ?? []).flatMap((step) =>
      step.hunks
        ? [
            {
              type: "edit" as const,
              path: step.path ?? props.file.path,
              hunks: step.hunks,
              added: step.added ?? 0,
              removed: step.removed ?? 0,
              edits: step.edits ?? 1,
              ...(step.created ? { created: true } : {}),
              ...(step.rewritten ? { rewritten: true } : {}),
              ...(step.truncated ? { truncated: true } : {}),
            },
          ]
        : [],
    );
    return cards.length ? JobDiff.file(cards) : undefined;
  }, [whole.steps, props.file.path]);
  const file = fullFile ?? props.file;
  const [open, setOpen] = useState(props.defaultOpen);
  const [expanded, setAll] = useState(false);
  const all = expanded || Boolean(fullFile);
  const { dir, name } = JobCardFormat.splitPath(file.path);
  const hasBody = file.rows.length > 0;
  const shown = all ? file.rows : file.rows.slice(0, JobDiff.LINES);
  const hidden = file.rows.length - shown.length;
  const tokens = useMemo(() => {
    const language = highlightLanguageOf(file.path);
    if (!language || !open) return undefined;
    // Light colour: each line highlighted on its own (an edit's hunk is a
    // fragment, not a file the highlighter could parse whole).
    return file.rows.map((row) =>
      row.type === "gap" ? [] : (highlightLines(row.text, language)[0] ?? []),
    );
  }, [file.path, file.rows, open]);

  return (
    <div
      data-testid="job-diff-card"
      data-path={file.path}
      className="bg-card border-border overflow-hidden rounded-lg border text-xs"
    >
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <button
          type="button"
          data-testid="job-diff-toggle"
          aria-expanded={open && hasBody}
          disabled={!hasBody}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
        >
          {hasBody ? (
            open ? (
              <ChevronDown className="text-muted-foreground size-3.5 shrink-0" />
            ) : (
              <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
            )
          ) : null}
          <FileIcon path={file.path} />
          <span
            title={file.path}
            className="min-w-0 truncate font-mono"
            data-testid="job-diff-path"
          >
            <span className="text-muted-foreground">{dir}</span>
            <span className="text-foreground font-medium">{name}</span>
          </span>
          {file.created && (
            <span
              data-testid="job-diff-pill"
              className="bg-success/15 text-success-text shrink-0 rounded px-1.5 text-[10px] font-medium"
            >
              {tr("assistant.card.diff.new")}
            </span>
          )}
          {file.rewritten && (
            <span
              data-testid="job-diff-pill"
              className="bg-primary/10 text-primary shrink-0 rounded px-1.5 text-[10px] font-medium"
            >
              {tr("assistant.card.diff.rewritten")}
            </span>
          )}
          {file.edits > 1 && (
            <span className="text-muted-foreground shrink-0 text-[11px]">
              {tr("assistant.card.diff.edits", { args: [String(file.edits)] })}
            </span>
          )}
        </button>
        {!props.noCounts && (
          <span
            data-testid="job-diff-counts"
            className="shrink-0 font-mono text-[11px]"
          >
            <span className="text-success-text">+{file.added}</span>{" "}
            <span className="text-danger-text">-{file.removed}</span>
          </span>
        )}
        {props.openHref && (
          <Link
            href={props.openHref}
            data-testid="job-diff-open"
            onClick={(event) => {
              if (!props.onOpen || !isPlainLeftClick(event)) return;
              event.preventDefault();
              props.onOpen();
            }}
            className="text-muted-foreground hover:text-foreground shrink-0 text-[11px] hover:underline"
          >
            {tr("assistant.card.diff.open")}
          </Link>
        )}
      </div>
      {open && hasBody && (
        <div className="border-border hljs overflow-x-auto border-t font-mono text-xs">
          <table className="w-full border-collapse">
            <tbody>
              {shown.map((row, index) =>
                row.type === "gap" ? (
                  <tr
                    // Rows of a diff have no id but their place.
                    key={index}
                    className="bg-hover-weak text-muted-foreground"
                  >
                    <td colSpan={4} className="h-2" />
                  </tr>
                ) : (
                  <tr
                    key={index}
                    data-kind={row.type}
                    className={cn(
                      row.type === "add"
                        ? "bg-green-500/10"
                        : row.type === "remove"
                          ? "bg-red-500/10"
                          : undefined,
                    )}
                  >
                    <td className="text-muted-foreground w-1 px-2 text-right select-none">
                      {row.oldLine ?? ""}
                    </td>
                    <td className="text-muted-foreground w-1 px-2 text-right select-none">
                      {row.newLine ?? ""}
                    </td>
                    <td
                      className={cn(
                        "w-4 select-none",
                        row.type === "add"
                          ? "text-success-text"
                          : row.type === "remove"
                            ? "text-danger-text"
                            : "text-muted-foreground",
                      )}
                    >
                      {row.type === "add"
                        ? "+"
                        : row.type === "remove"
                          ? "-"
                          : " "}
                    </td>
                    <td className="pr-4 whitespace-pre">
                      {tokens?.[index]?.length
                        ? tokens[index]!.map((token, t) =>
                            token.className ? (
                              <span key={t} className={token.className}>
                                {token.value}
                              </span>
                            ) : (
                              token.value
                            ),
                          )
                        : row.text}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
      {open && hidden > 0 && (
        <button
          type="button"
          data-testid="job-diff-more"
          onClick={() => setAll(true)}
          className="border-border text-muted-foreground hover:text-foreground w-full border-t px-3 py-1 text-left text-[11px] hover:underline"
        >
          {tr("assistant.card.diff.more", { args: [String(hidden)] })}
        </button>
      )}
      {file.truncated && (
        <div
          data-testid="job-diff-truncated"
          className="border-border text-muted-foreground border-t px-3 py-1 text-[11px]"
        >
          {tr("assistant.card.diff.truncated")}
          {props.full && !fullFile && (
            <>
              {" · "}
              {whole.loading ? (
                tr("assistant.card.full.loading")
              ) : whole.steps ? (
                tr("assistant.card.full.gone")
              ) : (
                <button
                  type="button"
                  data-testid="job-diff-show-full"
                  onClick={() => {
                    whole.ask();
                    setOpen(true);
                  }}
                  className="hover:text-foreground hover:underline"
                >
                  {tr("assistant.card.diff.showFull")}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default JobDiffCard;
