import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { StackDiffLine } from "./StackLineDiff.ts";

export interface StackRevisionDiffProps {
  /** Absent when the files are too long to compare here. */
  lines?: StackDiffLine[];
  /** Show every line: a file with nothing to be compared with. */
  whole?: boolean;
}

/**
 * Two revisions' compose files, line by line, each with its number: removed
 * lines red, added ones green, and around them a few unchanged ones. A rule
 * stands for the unchanged lines left out.
 */
const StackRevisionDiff = (props: StackRevisionDiffProps) => {
  const { tr } = useI18n();
  const { lines } = props;
  if (!lines) {
    return (
      <p className="text-muted-foreground border-t p-4">
        {tr("stacks.revisions.tooLarge")}
      </p>
    );
  }
  if (!props.whole && lines.every((line) => line.kind === "same")) {
    return (
      <p className="text-muted-foreground border-t p-4">
        {tr("stacks.revisions.same")}
      </p>
    );
  }

  const near = (index: number) =>
    props.whole ||
    lines
      .slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1)
      .some((line) => line.kind !== "same");

  return (
    <div
      className="bg-background overflow-x-auto border-t py-1.5 font-mono text-xs"
      data-testid="stack-revision-diff"
    >
      <div className="w-max min-w-full">
        {numberLines(lines).map((line, index) =>
          near(index) ? (
            <div
              // The list is replaced whole, never edited.
              key={index}
              className={cn(
                "flex whitespace-pre",
                line.kind === "add" && "bg-success/10 text-success-text",
                line.kind === "del" && "bg-danger/10 text-danger-text",
                line.kind === "same" && "text-muted-foreground",
              )}
            >
              <span
                className="text-muted-foreground w-11 flex-none pe-3 text-end select-none"
                aria-hidden
              >
                {line.number}
              </span>
              <span className="w-4 flex-none select-none">
                {line.kind === "add" ? "+" : line.kind === "del" ? "-" : ""}
              </span>
              <span className="pe-4">{line.text}</span>
            </div>
          ) : index > 0 && near(index - 1) ? (
            <div key={index} className="my-1 border-t border-dashed" />
          ) : null,
        )}
      </div>
    </div>
  );
};

export default StackRevisionDiff;

/**
 * How many unchanged lines stay on each side of a change.
 */
const CONTEXT = 3;

/**
 * Each line with its number: a removed one's in the older file, any other's
 * in the newer.
 */
const numberLines = (lines: StackDiffLine[]) => {
  let before = 0;
  let after = 0;
  return lines.map((line) => {
    if (line.kind !== "add") before++;
    if (line.kind !== "del") after++;
    return { ...line, number: line.kind === "del" ? before : after };
  });
};
