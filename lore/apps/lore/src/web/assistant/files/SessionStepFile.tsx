import { cn } from "@alepha/ui";

import SessionFileName from "./SessionFileName.tsx";

export interface SessionStepFileProps {
  path: string;
  /**
   * The pane shows what this step did.
   */
  active: boolean;
  onOpen: () => void;
}

/**
 * The file a step of the conversation read or edited: a button that opens it
 * in the pane. In a step's `<summary>`, which it does not toggle.
 */
const SessionStepFile = (props: SessionStepFileProps) => (
  <button
    type="button"
    title={props.path}
    aria-pressed={props.active}
    data-testid="session-step-file"
    onClick={props.onOpen}
    className={cn(
      "hover:bg-hover-weak flex max-w-full rounded px-1 text-start",
      props.active && "bg-hover",
    )}
  >
    <SessionFileName path={props.path} />
  </button>
);

export default SessionStepFile;
