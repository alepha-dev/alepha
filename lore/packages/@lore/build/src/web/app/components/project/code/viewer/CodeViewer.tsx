import { cn } from "@alepha/ui";
import { highlightLanguageOf, highlightLines } from "@alepha/ui/markdown";
import type { Infer } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { codeBlameSchema } from "../../../../../../api/schemas/codeBlameSchema.ts";
import type { CodeLogEntry } from "../../../../../../api/schemas/codeLogEntrySchema.ts";
import { codeHref } from "../codeHref.ts";
import { codeHeatColor } from "../parts/codeHeat.ts";
import CodeLineCard from "./CodeLineCard.tsx";
import CodeSelectionBar from "./CodeSelectionBar.tsx";
import CodeViewerLine from "./CodeViewerLine.tsx";

export interface CodeViewerProps {
  path: string;
  text: string;
  projectSlug: string;
  /**
   * `page`: the Code page. `panel`: beside a chat, with narrower numbers.
   */
  density?: "page" | "panel";
  /**
   * Who wrote each line, once known: the stripe is drawn from it, and the
   * file reads the same without.
   */
  blame?: Infer<typeof codeBlameSchema>;
  /**
   * The stripe is widened into blame.
   */
  wide?: boolean;
  /**
   * The lines of this quest stay lit, the others dim.
   */
  focusQuest?: number;
  /**
   * The selected range, 1-based and inclusive. The owner keeps it: a page in
   * its URL, a pane in its state.
   */
  selected?: [number, number];
  onSelect: (range: [number, number] | undefined) => void;
  /**
   * What the selection bar offers; see `CodeSelectionBar`.
   */
  onCopyLink?: (range: [number, number]) => void;
  onAsk?: (range: [number, number]) => void;
  onQuest?: (range: [number, number]) => void;
  askLabel?: string;
}

/**
 * A repository's file, the one viewer of the Code pages and of a bot
 * session's pane (#E257): highlighted, its lines numbered and selectable,
 * and a stripe beside the numbers whose colour says how recent each line is.
 * Blame is that same stripe, widened.
 *
 * It owns its scroll, both ways, so the stripe and the numbers stay put
 * while a long line is read.
 */
const CodeViewer = (props: CodeViewerProps) => {
  const dt = useInject(DateTimeProvider);
  const { path, text, blame, projectSlug, selected } = props;
  const density = props.density ?? "page";
  const scroller = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<
    { commit: CodeLogEntry; at: DOMRect } | undefined
  >();

  const lines = useMemo(
    () => highlightLines(text.replace(/\n$/, ""), highlightLanguageOf(path)),
    [text, path],
  );

  const owners = useMemo(() => {
    const now = dt.nowMillis();
    const commits = new Map(blame?.commits.map((it) => [it.sha, it]));
    const out: Array<Owner | undefined> = [];
    for (const range of blame?.ranges ?? []) {
      const commit = range.commitSha ? commits.get(range.commitSha) : undefined;
      if (!commit) continue;
      const heat = codeHeatColor(commit.committedAt, now);
      const [parent] = commit.parents;
      for (let line = range.startLine; line <= range.endLine; line++) {
        out[line] = {
          commit,
          heat,
          first: line === range.startLine,
          commitHref: `/${projectSlug}/code/commit/${commit.sha}`,
          beforeHref: parent
            ? (`${codeHref("blob", projectSlug, parent, range.originalPath ?? path)}?blame=true` as `/${string}`)
            : undefined,
        };
      }
    }
    return out;
  }, [blame, projectSlug, path]);

  // The first selected line is brought into view when it changes, never when
  // a selection grows under the reader's own pointer.
  const start = selected?.[0];
  const picked = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (start === undefined || picked.current === start) return;
    scroller.current
      ?.querySelector(`[data-line="${start}"]`)
      ?.scrollIntoView?.({ block: "center" });
  }, [start, path]);

  const latest = useRef({ selected, onSelect: props.onSelect });
  latest.current = { selected, onSelect: props.onSelect };
  const select = useCallback((line: number, extend: boolean) => {
    const now = latest.current.selected;
    const range: [number, number] | undefined =
      extend && now
        ? [Math.min(now[0], line), Math.max(now[1], line)]
        : now?.[0] === line && now[1] === line
          ? undefined
          : [line, line];
    picked.current = range?.[0];
    latest.current.onSelect(range);
  }, []);
  const onHover = useCallback(
    (commit: CodeLogEntry | undefined, at?: DOMRect) =>
      setHover(commit && at ? { commit, at } : undefined),
    [],
  );

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape clears the selection wherever the reader is in the file; the bar's button does the same */}
      <div
        ref={scroller}
        role="region"
        aria-label={path}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
        tabIndex={0}
        data-testid="code-lines"
        onScroll={() => hover && setHover(undefined)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && selected) props.onSelect(undefined);
        }}
        className={cn(
          "lore-code focus-visible:ring-ring/50 min-h-0 flex-1 overflow-auto py-2 outline-none focus-visible:ring-[3px] focus-visible:ring-inset",
          // Room under the last line for the bar that floats over it.
          selected && "pb-16",
        )}
      >
        <div className="w-max min-w-full">
          {lines.map((tokens, index) => {
            const number = index + 1;
            const owner = owners[number];
            return (
              <CodeViewerLine
                key={number}
                number={number}
                tokens={tokens}
                density={density}
                active={
                  selected !== undefined &&
                  number >= selected[0] &&
                  number <= selected[1]
                }
                focus={
                  props.focusQuest === undefined
                    ? undefined
                    : owner?.commit.quests.some(
                          (it) => it.number === props.focusQuest,
                        )
                      ? "lit"
                      : "dim"
                }
                commit={owner?.commit}
                heat={owner?.heat}
                first={owner?.first ?? false}
                wide={props.wide ?? false}
                commitHref={owner?.commitHref}
                beforeHref={owner?.first ? owner.beforeHref : undefined}
                onSelect={select}
                onHover={onHover}
              />
            );
          })}
        </div>
      </div>
      {hover && <CodeLineCard commit={hover.commit} at={hover.at} />}
      {selected && (
        <CodeSelectionBar
          range={selected}
          density={density}
          onCopyLink={props.onCopyLink && (() => props.onCopyLink?.(selected))}
          onAsk={props.onAsk && (() => props.onAsk?.(selected))}
          askLabel={props.askLabel}
          onQuest={props.onQuest && (() => props.onQuest?.(selected))}
          onClear={() => props.onSelect(undefined)}
        />
      )}
    </div>
  );
};

export default CodeViewer;

interface Owner {
  commit: CodeLogEntry;
  heat: string;
  first: boolean;
  commitHref: `/${string}`;
  beforeHref?: `/${string}`;
}
