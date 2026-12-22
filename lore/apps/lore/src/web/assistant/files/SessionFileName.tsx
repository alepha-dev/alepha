import { cn } from "@alepha/ui";
import { FileIcon } from "@lore/build/web";

import { formatTouchedFileDisplay } from "../assistantTouchedFiles.ts";

export interface SessionFileNameProps {
  path: string;
  className?: string;
}

/**
 * A session's file on one line: its icon, its name, then its folder, which
 * gives way first.
 */
const SessionFileName = (props: SessionFileNameProps) => {
  const { basename, dir } = formatTouchedFileDisplay(props.path);
  return (
    <span className={cn("flex min-w-0 items-center gap-2", props.className)}>
      <FileIcon path={props.path} />
      <span
        data-testid="session-file-name"
        className="text-foreground max-w-full shrink-0 truncate font-medium"
      >
        {basename}
      </span>
      {dir && (
        <span
          data-testid="session-file-dir"
          className="text-muted-foreground min-w-0 truncate"
        >
          {dir}
        </span>
      )}
    </span>
  );
};

export default SessionFileName;
