import { cn } from "@alepha/ui";
import type { Infer } from "alepha";
import {
  CircleCheck,
  CircleX,
  GitCommitVertical,
  LoaderCircle,
} from "lucide-react";

import type { codeVerifySchema } from "../../../../../../api/schemas/codeVerifySchema.ts";

export interface CodeVerifyIconProps {
  /**
   * Absent when nothing checked it.
   */
  state?: Infer<typeof codeVerifySchema>["state"];
  className?: string;
}

/**
 * What Verify said, as an icon; a plain commit when it said nothing.
 */
const CodeVerifyIcon = (props: CodeVerifyIconProps) => {
  const [Icon, tone] =
    props.state === "passing"
      ? [CircleCheck, "text-success"]
      : props.state === "failing"
        ? [CircleX, "text-danger"]
        : props.state === "pending"
          ? [LoaderCircle, "text-warning-text"]
          : [GitCommitVertical, "text-muted-foreground"];
  return (
    <Icon
      aria-hidden
      data-verify={props.state ?? "none"}
      className={cn("size-4 shrink-0", tone, props.className)}
    />
  );
};

export default CodeVerifyIcon;
