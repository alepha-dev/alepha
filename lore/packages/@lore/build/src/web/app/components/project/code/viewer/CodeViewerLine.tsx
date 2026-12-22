import { cn, TimeAgo } from "@alepha/ui";
import type { HighlightToken } from "@alepha/ui/markdown";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { History } from "lucide-react";
import { memo, type MouseEvent } from "react";

import type { CodeLogEntry } from "../../../../../../api/schemas/codeLogEntrySchema.ts";
import CodeAuthor from "../parts/CodeAuthor.tsx";
import { commitSubject } from "../parts/commitSubject.ts";
import CodeTokens from "./CodeTokens.tsx";

export interface CodeViewerLineProps {
  number: number;
  tokens: HighlightToken[];
  density: "page" | "panel";
  /**
   * The line is selected.
   */
  active: boolean;
  /**
   * Another quest is in focus: `lit` for its lines, `dim` for the rest.
   */
  focus?: "lit" | "dim";
  /**
   * The commit that wrote the line, once blame has answered.
   */
  commit?: CodeLogEntry;
  /**
   * The stripe's colour.
   */
  heat?: string;
  /**
   * The first line of a run of one commit.
   */
  first: boolean;
  /**
   * The stripe is widened into blame.
   */
  wide: boolean;
  commitHref?: `/${string}`;
  /**
   * The blame before that commit, on the first line of a run.
   */
  beforeHref?: `/${string}`;
  onSelect: (line: number, extend: boolean) => void;
  onHover: (commit: CodeLogEntry | undefined, at?: DOMRect) => void;
}

/**
 * One line of a file: the age stripe, its number, its tokens. Memoized, with
 * nothing but values and stable callbacks for props: a hover or a selection
 * re-renders the lines it changes, not the file's thousands.
 */
const CodeViewerLine = memo((props: CodeViewerLineProps) => {
  const { tr } = useI18n();
  const { number, commit, wide, first, active } = props;
  const enter = (event: { currentTarget: HTMLElement }) =>
    commit &&
    props.onHover(commit, event.currentTarget.getBoundingClientRect());
  const leave = () => props.onHover(undefined);
  return (
    <div
      id={`L${number}`}
      data-line={number}
      data-selected={active || undefined}
      data-focus={props.focus}
      className={cn(
        "group/line flex h-5",
        active && "bg-primary/10",
        wide && first && number > 1 && "shadow-[inset_0_1px_0_0_var(--border)]",
        props.focus === "dim" && "opacity-30",
        props.focus === "lit" && !active && "bg-primary/[0.07]",
      )}
    >
      <div className="bg-background sticky start-0 z-[1] flex shrink-0">
        {commit && props.commitHref ? (
          <span
            className={cn(
              "flex h-5 items-center overflow-hidden font-sans transition-[width] duration-200 motion-reduce:transition-none",
              wide ? "w-[250px] max-sm:w-36" : "w-2.5",
            )}
          >
            <Link
              href={props.commitHref}
              aria-label={tr("code.viewer.line", {
                args: [String(number), commit.subject],
              })}
              tabIndex={wide && first ? 0 : -1}
              onMouseEnter={enter}
              onMouseLeave={leave}
              onFocus={enter}
              onBlur={leave}
              className="flex h-5 min-w-0 flex-1 items-center gap-2 text-xs"
            >
              <span
                className="h-5 w-[3px] shrink-0"
                style={{ background: props.heat }}
              />
              {wide && first && (
                <>
                  <CodeAuthor commit={commit} className="size-3.5" />
                  <span className="min-w-0 flex-1 truncate">
                    {commitSubject(commit.subject).text}
                  </span>
                  <TimeAgo
                    compact
                    value={commit.committedAt * 1000}
                    className="text-muted-foreground shrink-0 text-[11px] tabular-nums max-sm:hidden"
                  />
                </>
              )}
            </Link>
            {wide && first && (
              <span className="flex w-6 shrink-0 justify-center">
                {props.beforeHref && (
                  <Link
                    href={props.beforeHref}
                    aria-label={tr("code.blame.before")}
                    title={tr("code.blame.before")}
                    className="text-muted-foreground hover:text-foreground opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100"
                  >
                    <History aria-hidden className="size-3" />
                  </Link>
                )}
              </span>
            )}
          </span>
        ) : (
          <span
            aria-hidden
            className={cn("h-5", wide ? "w-[250px] max-sm:w-36" : "w-2.5")}
          />
        )}
        <a
          href={`#L${number}`}
          tabIndex={-1}
          onClick={(event: MouseEvent) => {
            event.preventDefault();
            props.onSelect(number, event.shiftKey);
          }}
          className={cn(
            "text-muted-foreground/70 hover:text-foreground h-5 pe-4 text-end tabular-nums select-none",
            props.density === "page" ? "w-14" : "w-11",
            active && "text-primary",
          )}
        >
          {number}
        </a>
      </div>
      <span className="pe-8 whitespace-pre">
        <CodeTokens tokens={props.tokens} />
      </span>
    </div>
  );
});

CodeViewerLine.displayName = "CodeViewerLine";

export default CodeViewerLine;
