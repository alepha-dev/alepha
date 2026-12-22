import { Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { CodeDelta } from "@lore/build/web";
import { ChevronRight } from "lucide-react";

import type { TouchedFileEntry } from "../assistantTouchedFiles.ts";
import SessionFileName from "./SessionFileName.tsx";

export interface SessionTouchedFileProps {
  file: TouchedFileEntry;
  delta?: { additions: number; deletions: number };
  /**
   * Opens it in the pane; without it, a click goes to its step.
   */
  onOpen?: () => void;
  onFocusStep: (stepId: string) => void;
}

/**
 * A file of the Touched list.
 */
const SessionTouchedFile = (props: SessionTouchedFileProps) => {
  const { file } = props;
  return (
    <li>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="inspector-touched-file"
              data-kind={file.kind}
              data-path={file.path}
              disabled={!props.onOpen && !file.stepId}
              onClick={() => {
                if (file.stepId) props.onFocusStep(file.stepId);
                props.onOpen?.();
              }}
              className="hover:bg-hover-weak -mx-2 flex h-[30px] w-[calc(100%+1rem)] items-center gap-2 rounded-lg px-2 text-start text-[13px] transition-colors disabled:cursor-default disabled:opacity-70"
            />
          }
        >
          <SessionFileName path={file.path} className="flex-1" />
          {props.delta && <CodeDelta {...props.delta} />}
          {props.onOpen && (
            <ChevronRight
              aria-hidden
              className="text-muted-foreground size-3.5 shrink-0"
            />
          )}
        </TooltipTrigger>
        <TooltipContent side="left">
          <span className="font-mono text-xs">{file.path}</span>
        </TooltipContent>
      </Tooltip>
    </li>
  );
};

export default SessionTouchedFile;
