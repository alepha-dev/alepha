import {
  Button,
  cn,
  PaneRail,
  PaneResizer,
  Sheet,
  SheetContent,
  SheetTitle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import { useStore } from "alepha/react";
import { PanelRightOpen, PictureInPicture2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { sessionPaneAtom } from "./files/sessionPaneAtom.ts";

export interface AgentsWorkspaceProps {
  title: ReactNode;
  /**
   * The bot of the session, before the title: a phone's way to switch, which
   * has no sidebar beside the page (#Q6112).
   */
  bot?: ReactNode;
  /**
   * The title only says the bot's name again: kept for a screen reader.
   */
  titleHidden?: boolean;
  session?: AssistantSessionResource;
  inspectorOpen: boolean;
  isBelowLg?: boolean;
  onToggleInspector: () => void;
  onFloat?: () => void;
  floatLabel: string;
  openInspectorLabel: string;
  /**
   * Optional operational controls rendered in the top bar (e.g. `JobSessionActions`
   * for `Job` Agent Sessions, #E236, #Q5600).
   */
  headerActions?: ReactNode;
  /**
   * What the session's job does now (#Q6540), before its machine and model.
   */
  headerState?: ReactNode;
  center: ReactNode;
  inspector?: ReactNode;
  /**
   * The pane shows a file (#Q6154): it is wider, and its width is the
   * reader's to set.
   */
  inspectorWide?: boolean;
}

/**
 * The Folio-style two-pane page shell for Agents mode (#Q5579): a 44 px
 * toolbar (`h-11 border-b`) sharing one bottom border with the right
 * inspector's `PaneTabs` on the page background, no menubar, `PaneRail` when
 * the inspector collapses, and a `Sheet` below `lg`.
 */
const AgentsWorkspace = (props: AgentsWorkspaceProps) => {
  const measuredBelowLg = useBelowBreakpoint(1023);
  const isBelowLg = props.isBelowLg ?? measuredBelowLg;
  const [pane, setPane] = useStore(sessionPaneAtom);
  const [dragged, setDragged] = useState<number | undefined>();
  const width = dragged ?? pane.width ?? FILE_WIDTH;
  const sessionParts = props.session
    ? [props.session.machineSlug, props.session.model].filter(Boolean)
    : [];

  return (
    <div
      data-testid="agents-workspace"
      className="bg-background relative flex h-full min-h-0 flex-1 overflow-hidden"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header
          data-testid="assistant-harness-topbar"
          className="border-border flex h-11 shrink-0 items-center gap-2 border-b px-3"
        >
          {props.bot}
          <h2
            data-testid="agents-workspace-title"
            className={cn(
              "min-w-0 truncate text-sm",
              props.bot ? "text-muted-foreground" : "font-semibold",
              props.titleHidden && "sr-only",
            )}
          >
            {props.title}
          </h2>
          <div className="flex-1" />
          {props.headerState}
          {props.headerState && sessionParts.length > 0 && (
            <span
              aria-hidden="true"
              className="bg-border mx-1 h-3.5 w-px shrink-0 max-md:hidden"
            />
          )}
          {sessionParts.length > 0 && (
            <div
              data-testid="assistant-harness-session-strip"
              className="text-muted-foreground hidden items-center gap-1.5 truncate text-xs md:flex"
            >
              <span
                aria-label={
                  props.session?.warm ? "Warm session" : "Cold session"
                }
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
          {props.headerActions}
          {props.onFloat && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="minimal"
                    className="max-md:hidden"
                    aria-label={props.floatLabel}
                    data-testid="assistant-float-button"
                    onClick={props.onFloat}
                  />
                }
              >
                <PictureInPicture2 className="size-3.5" />
              </TooltipTrigger>
              <TooltipContent>{props.floatLabel}</TooltipContent>
            </Tooltip>
          )}
          {props.inspector && isBelowLg && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="minimal"
                    aria-label={props.openInspectorLabel}
                    data-testid="assistant-inspector-sheet-toggle"
                    onClick={props.onToggleInspector}
                  />
                }
              >
                <PanelRightOpen className="size-3.5" />
              </TooltipTrigger>
              <TooltipContent>{props.openInspectorLabel}</TooltipContent>
            </Tooltip>
          )}
        </header>

        <div
          data-testid="assistant-harness-center"
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {props.center}
        </div>
      </div>

      {props.inspector && !isBelowLg && props.inspectorOpen && (
        <aside
          data-testid="assistant-harness-inspector-pane"
          style={props.inspectorWide ? { width } : undefined}
          className={cn(
            "border-border relative flex h-full min-h-0 shrink-0 flex-col border-l",
            props.inspectorWide ? "max-w-[65%]" : "w-80",
          )}
        >
          {props.inspector}
          {props.inspectorWide && (
            <PaneResizer
              side="left"
              quiet
              width={width}
              onResize={setDragged}
              onCancel={() => setDragged(undefined)}
              onWidth={(next) => {
                setDragged(undefined);
                setPane({ ...pane, width: next });
              }}
              minWidth={340}
              maxWidth={900}
              defaultWidth={FILE_WIDTH}
            />
          )}
        </aside>
      )}

      {props.inspector && !isBelowLg && !props.inspectorOpen && (
        <PaneRail
          side="right"
          label={props.openInspectorLabel}
          onExpand={props.onToggleInspector}
          data-testid="assistant-inspector-rail"
        />
      )}

      {props.inspector && isBelowLg && (
        <Sheet
          open={props.inspectorOpen}
          onOpenChange={(open) => {
            if (open !== props.inspectorOpen) props.onToggleInspector();
          }}
        >
          <SheetContent
            side="right"
            // The inspector has its own, and an open file its way back.
            showCloseButton={false}
            className={cn(
              "p-0",
              props.inspectorWide
                ? "data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
                : "w-80",
            )}
          >
            <SheetTitle className="sr-only">Session inspector</SheetTitle>
            {props.inspector}
          </SheetContent>
        </Sheet>
      )}
    </div>
  );
};

export default AgentsWorkspace;

/**
 * The pane's width on a file until the reader sets one, in pixels.
 */
const FILE_WIDTH = 560;

export const useBelowBreakpoint = (maxWidthPx: number): boolean => {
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
