import { useDroppable } from "@alepha/ui/sortable";
import type { ReactNode } from "react";

export interface AgentsDropZoneProps {
  id: "pinned" | "unpinned";
  testId: string;
  /**
   * A session dropped now lands here.
   */
  active: boolean;
  open?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * One of the two parts of the Bots sidebar a session is dropped in: Pinned,
 * and everything under it.
 */
const AgentsDropZone = (props: AgentsDropZoneProps) => {
  const { setNodeRef } = useDroppable({ id: props.id });
  return (
    <div
      ref={setNodeRef}
      data-testid={props.testId}
      data-drop-active={props.active ? "true" : "false"}
      data-open={props.open === undefined ? undefined : String(props.open)}
      className={props.className}
    >
      {props.children}
    </div>
  );
};

export default AgentsDropZone;
