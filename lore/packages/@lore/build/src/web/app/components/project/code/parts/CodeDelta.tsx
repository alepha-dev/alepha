import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

export interface CodeDeltaProps {
  additions: number;
  deletions: number;
  className?: string;
}

/**
 * Lines added and deleted; a side at zero is left out.
 */
const CodeDelta = (props: CodeDeltaProps) => {
  const { l } = useI18n();
  return (
    <span
      className={cn(
        "inline-flex shrink-0 gap-1.5 font-mono text-[11px] tabular-nums",
        props.className,
      )}
    >
      {props.additions > 0 && (
        <span className="text-[var(--code-add-strong)]">
          +{l(props.additions)}
        </span>
      )}
      {props.deletions > 0 && (
        <span className="text-[var(--code-del-strong)]">
          -{l(props.deletions)}
        </span>
      )}
    </span>
  );
};

export default CodeDelta;
