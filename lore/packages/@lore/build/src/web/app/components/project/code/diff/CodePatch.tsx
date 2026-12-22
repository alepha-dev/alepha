import { cn } from "@alepha/ui";
import { highlightLanguageOf } from "@alepha/ui/markdown";
import type { I18n } from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { UnfoldVertical } from "lucide-react";
import { Fragment, useMemo, useState } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import CodeDiffLine from "./CodeDiffLine.tsx";
import { gapBefore, highlightHunk, pairLines } from "./codeDiffView.ts";
import type { DiffFile } from "./diffFiles.ts";

export interface CodePatchProps {
  projectId: number;
  file: DiffFile;
  split: boolean;
}

/**
 * A file's hunks, highlighted, in one column or two, and the unchanged lines
 * between them read when asked for.
 */
const CodePatch = (props: CodePatchProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const { file, split } = props;
  const [gaps, setGaps] = useState<Record<number, string[]>>({});
  const language = highlightLanguageOf(file.path);
  const hunks = useMemo(
    () =>
      (file.hunks ?? []).map((hunk) => ({
        ...hunk,
        tokens: highlightHunk(hunk, language),
      })),
    [file.hunks, language],
  );
  const expand = useAction<[number, number, number], void>(
    {
      handler: async (_ctx, index, start, end) => {
        if (!file.newSha) return;
        const { lines } = await api.getCodeBlobLines({
          params: { projectId: props.projectId, sha: file.newSha },
          query: { start, end },
        });
        setGaps((current) => ({ ...current, [index]: lines }));
      },
    },
    [api, props.projectId, file.newSha],
  );

  const gap = (index: number) => {
    const range = gapBefore(hunks, index, file.newLineCount);
    if (!range) return null;
    const lines = gaps[index];
    if (lines) {
      return lines.map((value, at) => {
        const line = range.start + at;
        const id = `diff-${file.path}:new:${line}`;
        const tokens = [{ value }];
        return split ? (
          <div key={line} className="flex divide-x">
            <CodeDiffLine
              half
              kind="context"
              numbers={[line - range.delta]}
              tokens={tokens}
            />
            <CodeDiffLine
              half
              id={id}
              kind="context"
              numbers={[line]}
              tokens={tokens}
            />
          </div>
        ) : (
          <CodeDiffLine
            key={line}
            id={id}
            kind="context"
            numbers={[line - range.delta, line]}
            tokens={tokens}
          />
        );
      });
    }
    if (!file.newSha) {
      return index > 0 && index < hunks.length ? (
        <div className="bg-muted h-2" />
      ) : null;
    }
    return (
      <button
        type="button"
        disabled={expand.loading}
        className="bg-muted text-muted-foreground hover:text-foreground flex h-6 w-full items-center gap-2 ps-4 font-sans text-[11px] disabled:opacity-50"
        onClick={() => void expand.run(index, range.start, range.end)}
      >
        <UnfoldVertical aria-hidden className="size-3" />
        {range.end === range.start
          ? tr("code.diff.more.one")
          : tr("code.diff.more", { args: [l(range.end - range.start + 1)] })}
      </button>
    );
  };

  return (
    <div className={cn("lore-code pb-1", !split && "overflow-x-auto")}>
      <div className={cn(!split && "w-max min-w-full")}>
        {hunks.map((hunk, index) => (
          <Fragment key={`${hunk.oldStart}:${hunk.newStart}`}>
            {gap(index)}
            {split
              ? pairLines(hunk.lines).map(([before, after], at) => (
                  <div key={at} className="flex divide-x">
                    {[before, after].map((it, side) => {
                      const line =
                        it === undefined ? undefined : hunk.lines[it];
                      return line ? (
                        <CodeDiffLine
                          key={side}
                          half
                          id={
                            line.kind === "context" && side === 0
                              ? undefined
                              : `diff-${line.anchor}`
                          }
                          kind={line.kind}
                          numbers={[side === 0 ? line.oldLine : line.newLine]}
                          tokens={hunk.tokens[it!] ?? []}
                        />
                      ) : (
                        <div
                          key={side}
                          className="bg-muted/60 min-w-0 flex-1"
                        />
                      );
                    })}
                  </div>
                ))
              : hunk.lines.map((line, at) => (
                  <CodeDiffLine
                    key={line.anchor}
                    id={`diff-${line.anchor}`}
                    kind={line.kind}
                    numbers={[line.oldLine, line.newLine]}
                    tokens={hunk.tokens[at] ?? []}
                  />
                ))}
          </Fragment>
        ))}
        {gap(hunks.length)}
      </div>
    </div>
  );
};

export default CodePatch;
