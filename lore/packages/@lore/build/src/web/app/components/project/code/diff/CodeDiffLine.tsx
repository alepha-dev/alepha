import { cn } from "@alepha/ui";
import type { HighlightToken } from "@alepha/ui/markdown";

import CodeTokens from "../viewer/CodeTokens.tsx";

export interface CodeDiffLineProps {
  id?: string;
  kind: "context" | "add" | "del";
  /**
   * The numbers in front of it: both sides' in one column, its own in two.
   */
  numbers: Array<number | undefined>;
  tokens: HighlightToken[];
  /**
   * One side of a split diff, whose long lines wrap.
   */
  half?: boolean;
}

/**
 * One line of a diff.
 */
const CodeDiffLine = (props: CodeDiffLineProps) => (
  <div
    id={props.id}
    data-kind={props.kind}
    className={cn(
      "flex min-h-5 scroll-mt-12",
      props.half && "min-w-0 flex-1",
      props.kind === "add" &&
        "bg-[var(--code-add)] shadow-[inset_3px_0_0_0_var(--code-add-strong)]",
      props.kind === "del" &&
        "bg-[var(--code-del)] shadow-[inset_3px_0_0_0_var(--code-del-strong)]",
    )}
  >
    {props.numbers.map((it, at) => (
      <span
        key={at}
        className="text-muted-foreground w-11 shrink-0 pe-3 text-end tabular-nums select-none"
      >
        {it}
      </span>
    ))}
    <span
      className={cn(
        "pe-6",
        props.half
          ? "min-w-0 flex-1 wrap-anywhere whitespace-pre-wrap"
          : "whitespace-pre",
      )}
    >
      <CodeTokens tokens={props.tokens} />
    </span>
  </div>
);

export default CodeDiffLine;
