import { Button, DialogTitle, cn } from "@alepha/ui";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import { Minimize2, PanelLeft, PanelRight, X } from "lucide-react";
import type { ReactNode } from "react";

export interface AssistantHarnessTopBarProps {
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
}

/**
 * Single top bar of the expanded 3-pane Lore Bot Harness (#Q5420):
 * rail toggle, agent + conversation title + project, the live Bay session
 * strip (`machine · runner · model · ./src mode` with warm dot), inspector
 * toggle, collapse to float, and close.
 */
const AssistantHarnessTopBar = (props: AssistantHarnessTopBarProps) => {
  const sessionParts = props.session
    ? [
        props.session.machineSlug,
        props.session.runner,
        props.session.model,
        props.session.source === "read" ? "./src read" : "no ./src",
      ].filter(Boolean)
    : [];

  return (
    <header
      data-testid="assistant-harness-topbar"
      className="chrome border-border flex h-12 shrink-0 items-center gap-2 border-b px-3"
    >
      <Button
        type="button"
        size="icon-sm"
        variant="minimal"
        aria-label="Toggle conversations rail"
        aria-pressed={props.railOpen}
        data-testid="assistant-harness-rail-toggle"
        onClick={props.onToggleRail}
      >
        <PanelLeft className="size-4" />
      </Button>

      <div className="flex min-w-0 items-center gap-2">
        {props.icon}
        <DialogTitle className="truncate text-sm font-medium">
          {props.conversationTitle || props.agentName}
        </DialogTitle>
        <span className="text-muted-foreground hidden truncate text-xs sm:inline">
          · {props.projectTitle}
        </span>
      </div>

      {sessionParts.length > 0 && (
        <div
          data-testid="assistant-harness-session-strip"
          className="text-muted-foreground ms-auto hidden items-center gap-1.5 truncate font-mono text-[11px] md:flex"
        >
          <span
            aria-label={props.session?.warm ? "Warm session" : "Cold session"}
            data-testid="assistant-harness-warm-dot"
            className={cn(
              "inline-block size-2 shrink-0 rounded-full",
              props.session?.warm
                ? "bg-success-text"
                : "bg-muted-foreground/40",
            )}
          />
          <span className="truncate">{sessionParts.join(" · ")}</span>
        </div>
      )}

      <div className="ms-auto flex shrink-0 items-center gap-1 md:ms-2">
        <Button
          type="button"
          size="icon-sm"
          variant="minimal"
          aria-label="Toggle inspector"
          aria-pressed={props.inspectorOpen}
          data-testid="assistant-harness-inspector-toggle"
          onClick={props.onToggleInspector}
        >
          <PanelRight className="size-4" />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="minimal"
          aria-label="Collapse to floating panel"
          data-testid="ai-chat-maximize"
          onClick={props.onCollapse}
        >
          <Minimize2 className="size-4" />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="minimal"
          aria-label="Close"
          data-testid="assistant-harness-close"
          onClick={props.onClose}
        >
          <X className="size-4" />
        </Button>
      </div>
    </header>
  );
};

export default AssistantHarnessTopBar;
