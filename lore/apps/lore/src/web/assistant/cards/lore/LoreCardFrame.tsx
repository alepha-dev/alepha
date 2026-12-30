import { cn } from "@alepha/ui";
import { type ReactNode, useRef } from "react";

import LorePen from "./LorePen.tsx";
import { useJustEnded } from "./useJustEnded.ts";

export interface LoreCardFrameProps {
  testId: string;
  /**
   * The agent writes in it, with a `LorePenCaret` where it is.
   */
  writing: boolean;
  /**
   * The call has not answered yet.
   */
  pending: boolean;
  refused?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * The card of what an agent writes in Lore (#Q6591): a tinted border and the
 * pen while it does, a short glow once it is filed.
 */
const LoreCardFrame = (props: LoreCardFrameProps) => {
  const box = useRef<HTMLDivElement>(null);
  const lifting = useJustEnded(props.writing, 450);
  const settling = useJustEnded(props.pending, 700);
  return (
    <div
      ref={box}
      data-testid={props.testId}
      data-state={
        props.writing ? "writing" : props.pending ? "pending" : "done"
      }
      className={cn(
        "border-border bg-card relative min-w-0 rounded-lg border text-sm",
        props.pending && "border-primary/40",
        props.refused && "border-danger/40",
        settling && "lore-settle",
        props.className,
      )}
    >
      {(props.writing || lifting) && (
        <LorePen box={box} writing={props.writing} />
      )}
      {props.children}
    </div>
  );
};

export default LoreCardFrame;
