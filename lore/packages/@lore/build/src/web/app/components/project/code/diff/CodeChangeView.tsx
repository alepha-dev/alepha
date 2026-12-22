import { Segmented, useIsMobile } from "@alepha/ui";
import { type I18n, LoreEmptyState } from "@lore/core/web";
import type { Infer } from "alepha";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Columns2, PanelLeft, PanelRight, Rows2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import type { codeDiffSchema } from "../../../../../../api/schemas/codeDiffSchema.ts";
import type { CodeDiffStat } from "../../../../../../api/schemas/codeDiffStatSchema.ts";
import { codeDiffAtom } from "../../../../atoms/codeDiffAtom.ts";
import { decodeCodePath } from "../codeHref.ts";
import CodePane from "../files/CodePane.tsx";
import { useCodePane } from "../files/useCodePane.ts";
import CodeIconButton from "../parts/CodeIconButton.tsx";
import { CODE_SCROLLER } from "../parts/whenNear.ts";
import CodeChangedFiles from "./CodeChangedFiles.tsx";
import CodeDiffFileView from "./CodeDiffFileView.tsx";
import { diffFiles } from "./diffFiles.ts";
import { loadGate } from "./loadGate.ts";

export interface CodeChangeViewProps {
  projectId: number;
  projectSlug: string;
  /**
   * The first page of the diff; absent when there is nothing to compare.
   */
  diff?: Infer<typeof codeDiffSchema>;
  stat?: CodeDiffStat;
  header: ReactNode;
  /**
   * After the view's own switches.
   */
  actions?: ReactNode;
  /**
   * Over the first file, scrolled with it.
   */
  intro?: ReactNode;
  /**
   * Said in place of the files when there are none.
   */
  empty: string;
  /**
   * What the pane beside the diff tells.
   */
  detailsLabel: string;
  details: ReactNode;
  "data-testid": string;
}

/**
 * A diff to read (#E257), a commit's or a comparison's: the files it changes,
 * every one of them in one scroll, and the story beside it. The tree lights
 * the file being read.
 */
const CodeChangeView = (props: CodeChangeViewProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [{ split }, setDiff] = useStore(codeDiffAtom);
  // Two columns of code do not fit on a phone.
  const mobile = useIsMobile();
  const tree = useCodePane("tree");
  const details = useCodePane("details");
  const scroller = useRef<HTMLDivElement>(null);
  const [gate] = useState(() => loadGate(LOADS));
  const { diff, stat } = props;
  const changed = useMemo(() => diff && diffFiles(diff, stat), [diff, stat]);
  const files = changed?.files ?? [];
  const [reading, setReading] = useState<string | undefined>();
  const [target, setTarget] = useState<string | undefined>();

  useEffect(() => {
    // The server never sees the hash: what it names is found here.
    const read = () => {
      const hash = window.location.hash;
      if (hash.startsWith("#diff-")) {
        setTarget(decodeCodePath(hash.slice("#diff-".length)));
      }
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  // The last file whose top is over the line, found by halves: a scroll must
  // not measure a thousand sections.
  const follow = () => {
    const root = scroller.current;
    if (!root) return;
    const sections = root.querySelectorAll<HTMLElement>("[data-diff-path]");
    const line = root.getBoundingClientRect().top + 48;
    let low = 0;
    let high = sections.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (sections[middle]!.getBoundingClientRect().top <= line) low = middle;
      else high = middle - 1;
    }
    setReading(sections[low]?.dataset.diffPath);
  };
  const pick = (path: string) => {
    tree.close();
    setReading(path);
    setTarget(path);
    document.getElementById(`diff-${path}`)?.scrollIntoView?.({
      block: "start",
    });
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}#diff-${encodeURI(path)}`,
    );
  };

  return (
    <div
      className="relative flex min-h-0 flex-1"
      data-testid={props["data-testid"]}
    >
      {changed && files.length > 0 && (
        <CodePane pane="tree" label={tr("code.diff.changed")} width={280}>
          <CodeChangedFiles
            changed={changed}
            selected={reading ?? files[0]?.path}
            onPick={pick}
          />
        </CodePane>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="@container/change shrink-0 border-b">
          <div className="flex flex-wrap items-start gap-2 px-2 py-2.5">
            <CodeIconButton
              icon={PanelLeft}
              label={tr("code.diff.changed")}
              onClick={tree.toggle}
              data-testid="code-tree-toggle"
            />
            <div className="min-w-0 flex-1 @max-[480px]/change:order-last @max-[480px]/change:basis-full @max-[480px]/change:px-2">
              {props.header}
            </div>
            <div className="ms-auto flex shrink-0 items-center gap-1">
              <Segmented
                size="sm"
                tone="neutral"
                className="max-sm:hidden"
                value={split ? "split" : "unified"}
                onChange={(value) => setDiff({ split: value === "split" })}
                options={[
                  {
                    value: "unified",
                    title: tr("code.diff.unified"),
                    label: (
                      <span className="hidden @[620px]/change:inline">
                        {tr("code.diff.unified")}
                      </span>
                    ),
                    icon: <Rows2 className="size-3.5" />,
                  },
                  {
                    value: "split",
                    title: tr("code.diff.split"),
                    label: (
                      <span className="hidden @[620px]/change:inline">
                        {tr("code.diff.split")}
                      </span>
                    ),
                    icon: <Columns2 className="size-3.5" />,
                  },
                ]}
              />
              {props.actions}
              <CodeIconButton
                icon={PanelRight}
                label={props.detailsLabel}
                onClick={details.toggle}
                data-testid="code-details-toggle"
              />
            </div>
          </div>
        </header>
        <div
          {...CODE_SCROLLER}
          ref={scroller}
          role="region"
          aria-label={tr("code.diff.changed")}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
          tabIndex={0}
          onScroll={follow}
          data-testid="code-diff"
          className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto pb-24 outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
        >
          {props.intro}
          {changed?.partial && (
            <p className="text-muted-foreground border-b px-4 py-2 text-xs">
              {tr("code.diff.partial")}
            </p>
          )}
          {diff &&
            files.map((file) => (
              <CodeDiffFileView
                key={`${diff.from}:${diff.to}:${file.path}`}
                file={file}
                projectId={props.projectId}
                projectSlug={props.projectSlug}
                from={diff.from}
                to={diff.to}
                split={split && !mobile}
                gate={gate}
                target={
                  target === file.path || target?.startsWith(`${file.path}:`)
                    ? target
                    : undefined
                }
              />
            ))}
          {files.length === 0 && (
            <LoreEmptyState mood="calm" title={props.empty} />
          )}
        </div>
      </div>
      <CodePane
        pane="details"
        label={props.detailsLabel}
        width={300}
        data-testid="code-change-details"
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-4 pb-6">
          {props.details}
        </div>
      </CodePane>
    </div>
  );
};

export default CodeChangeView;

/**
 * How many files' hunks are read at once.
 */
const LOADS = 4;
