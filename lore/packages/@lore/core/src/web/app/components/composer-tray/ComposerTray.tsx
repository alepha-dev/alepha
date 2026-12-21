import { cn } from "@alepha/ui";
import { useInject } from "alepha/react";

import {
  type ComposerTrayContext,
  ComposerTrayRegistry,
} from "../../registries/ComposerTrayRegistry.ts";
import ComposerTrayEntryView from "./ComposerTrayEntryView.tsx";

export interface ComposerTrayProps {
  context: ComposerTrayContext;
  className?: string;
}

/**
 * The tray docked on top of a conversation's composer (#Q5880): every
 * registered kind of pending input, in order. An entry with nothing pending
 * draws nothing, and an empty tray takes no room.
 */
const ComposerTray = (props: ComposerTrayProps) => {
  const registry = useInject(ComposerTrayRegistry);
  return (
    <div
      data-testid="composer-tray"
      className={cn(
        "flex max-h-[50vh] flex-col gap-2 overflow-y-auto empty:hidden",
        props.className,
      )}
    >
      {registry.entries().map((entry) => (
        <ComposerTrayEntryView
          key={entry.key}
          entry={entry}
          context={props.context}
        />
      ))}
    </div>
  );
};

export default ComposerTray;
