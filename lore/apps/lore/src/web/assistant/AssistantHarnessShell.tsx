import {
  Dialog,
  DialogContent,
  Sheet,
  SheetContent,
  SheetTitle,
} from "@alepha/ui";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import { type ReactNode, useEffect, useState } from "react";

import AssistantHarnessTopBar from "./AssistantHarnessTopBar.tsx";

export interface AssistantHarnessShellProps {
  icon: ReactNode;
  agentName: string;
  conversationTitle?: string;
  projectTitle: string;
  session?: AssistantSessionResource;
  railOpen: boolean;
  inspectorOpen: boolean;
  onToggleRail: () => void;
  onToggleInspector: () => void;
  onCollapse: () => void;
  onClose: () => void;
  rail: ReactNode;
  center: ReactNode;
  inspector?: ReactNode;
}

/**
 * Three-pane expanded overlay shell for Lore Bot Harness (#Q5420):
 * - Top bar (`chrome` surface)
 * - Left rail (`chrome` surface, collapsible; Sheet below `md`)
 * - Center conversation (`bg-card` surface, `max-w-3xl` measure inside `AiChatPanel`)
 * - Right inspector (`chrome` surface, collapsible; Sheet below `lg`)
 */
const AssistantHarnessShell = (props: AssistantHarnessShellProps) => {
  const isBelowMd = useBelowBreakpoint(767);
  const isBelowLg = useBelowBreakpoint(1023);

  return (
    <Dialog open onOpenChange={(next) => next || props.onCollapse()}>
      <DialogContent
        showCloseButton={false}
        data-testid="ai-chat-fullscreen"
        className="flex h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 motion-reduce:data-open:animate-none sm:max-w-[calc(100vw-2rem)]"
      >
        <AssistantHarnessTopBar
          icon={props.icon}
          agentName={props.agentName}
          conversationTitle={props.conversationTitle}
          projectTitle={props.projectTitle}
          session={props.session}
          railOpen={props.railOpen}
          inspectorOpen={props.inspectorOpen}
          onToggleRail={props.onToggleRail}
          onToggleInspector={props.onToggleInspector}
          onCollapse={props.onCollapse}
          onClose={props.onClose}
        />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {props.railOpen && !isBelowMd && (
            <aside
              data-testid="assistant-harness-rail-pane"
              className="chrome border-border flex w-64 shrink-0 flex-col border-e"
            >
              {props.rail}
            </aside>
          )}

          <main
            data-testid="assistant-harness-center"
            className="bg-card flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            {props.center}
          </main>

          {props.inspectorOpen && props.inspector && !isBelowLg && (
            <aside
              data-testid="assistant-harness-inspector-pane"
              className="chrome border-border flex w-80 shrink-0 flex-col border-s"
            >
              {props.inspector}
            </aside>
          )}
        </div>

        {/* Responsive Sheet for rail below md */}
        {isBelowMd && (
          <Sheet
            open={props.railOpen}
            onOpenChange={(open) => {
              if (!open && props.railOpen) props.onToggleRail();
            }}
          >
            <SheetContent side="left" className="chrome w-72 p-0">
              <SheetTitle className="sr-only">Conversations</SheetTitle>
              {props.rail}
            </SheetContent>
          </Sheet>
        )}

        {/* Responsive Sheet for inspector below lg */}
        {props.inspector && isBelowLg && (
          <Sheet
            open={props.inspectorOpen}
            onOpenChange={(open) => {
              if (!open && props.inspectorOpen) props.onToggleInspector();
            }}
          >
            <SheetContent side="right" className="chrome w-80 p-0">
              <SheetTitle className="sr-only">Session inspector</SheetTitle>
              {props.inspector}
            </SheetContent>
          </Sheet>
        )}
      </DialogContent>
    </Dialog>
  );
};

const useBelowBreakpoint = (maxWidthPx: number): boolean => {
  const [matches, setMatches] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(`(max-width: ${maxWidthPx}px)`).matches
      : false,
  );
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia(`(max-width: ${maxWidthPx}px)`);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [maxWidthPx]);
  return matches;
};

export default AssistantHarnessShell;
