import { Badge, type BadgeProps, cn } from "@alepha/ui";
import type { ReactNode } from "react";

export interface CodeRefTagProps {
  tone?: BadgeProps["tone"];
  icon?: ReactNode;
  title?: string;
  className?: string;
  children: ReactNode;
}

/**
 * Where a commit or a branch stands, in a word: deployed, landed, a tag.
 */
const CodeRefTag = (props: CodeRefTagProps) => (
  <Badge
    variant="tint"
    tone={props.tone ?? "neutral"}
    title={props.title}
    className={cn(
      "h-5 shrink-0 gap-1 rounded-md px-1.5 text-[11px]",
      props.className,
    )}
  >
    {props.icon}
    {props.children}
  </Badge>
);

export default CodeRefTag;
