import { cn } from "@alepha/ui";

import type { CodeCommitType } from "../../../../../../api/schemas/codeCommitTypeSchema.ts";
import { COMMIT_TYPES } from "./commitSubject.ts";

export interface CodeTypeTagProps {
  type?: CodeCommitType;
  className?: string;
}

/**
 * A commit's kind of change: its word beside a square in its hue.
 */
const CodeTypeTag = (props: CodeTypeTagProps) => {
  if (!props.type) return null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs",
        props.className,
      )}
    >
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-[3px]"
        style={{ background: `var(--fi-${COMMIT_TYPES[props.type]})` }}
      />
      {props.type}
    </span>
  );
};

export default CodeTypeTag;
