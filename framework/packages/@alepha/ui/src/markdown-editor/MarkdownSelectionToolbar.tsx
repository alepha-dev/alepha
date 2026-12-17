import type { EditorView } from "@codemirror/view";
import { useI18n } from "alepha/react/i18n";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "../core/Button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../core/Tooltip.tsx";
import { markdownCommands } from "./markdownCommands.ts";
import {
  MARKDOWN_TOOLBAR_GROUPS,
  markdownToolbarLabel,
} from "./markdownToolbarActions.ts";

import "./MarkdownEditor.css";

export interface MarkdownSelectionToolbarProps {
  /**
   * Live CodeMirror view whose selection coordinates position the bar.
   */
  view: EditorView;
}

interface ToolbarPosition {
  left: number;
  top: number;
}

const SHOW_AFTER_POINTER_UP_MS = 150;

/**
 * Floating formatting bar positioned above the active text selection inside a
 * CodeMirror markdown editor.
 */
export const MarkdownSelectionToolbar = (
  props: MarkdownSelectionToolbarProps,
) => {
  const { tr } = useI18n();
  const [position, setPosition] = useState<ToolbarPosition | null>(null);
  const dragging = useRef(false);
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sync = useCallback(() => {
    const view = props.view;
    if (dragging.current) return setPosition(null);
    const range = view.state.selection.main;
    if (range.empty || !view.hasFocus) return setPosition(null);

    const from = view.coordsAtPos(range.from);
    const to = view.coordsAtPos(range.to);
    if (!from || !to) return setPosition(null);

    setPosition({
      left: (from.left + to.right) / 2,
      top: Math.min(from.top, to.top),
    });
  }, [props.view]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!props.view.dom.contains(event.target as Node)) return;
      dragging.current = true;
      if (showTimer.current) clearTimeout(showTimer.current);
      setPosition(null);
    };

    const onPointerRelease = () => {
      if (!dragging.current) return;
      dragging.current = false;
      if (showTimer.current) clearTimeout(showTimer.current);
      showTimer.current = setTimeout(sync, SHOW_AFTER_POINTER_UP_MS);
    };

    // Reads CodeMirror's selection geometry once committed to the DOM.
    // oxlint-disable-next-line react/set-state-in-effect
    sync();
    document.addEventListener("selectionchange", sync);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerRelease, true);
    document.addEventListener("pointercancel", onPointerRelease, true);
    window.addEventListener("scroll", sync, true);
    window.addEventListener("resize", sync);
    return () => {
      document.removeEventListener("selectionchange", sync);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerRelease, true);
      document.removeEventListener("pointercancel", onPointerRelease, true);
      window.removeEventListener("scroll", sync, true);
      window.removeEventListener("resize", sync);
      if (showTimer.current) clearTimeout(showTimer.current);
    };
  }, [props.view, sync]);

  if (!position) return null;

  return (
    <div
      data-testid="markdown-selection-toolbar"
      className="bg-popover border-border pointer-events-auto fixed z-50 flex -translate-x-1/2 -translate-y-full items-center gap-0.5 rounded-md border p-0.5 shadow-md"
      style={{ left: position.left, top: position.top - 6 }}
    >
      {MARKDOWN_TOOLBAR_GROUPS.map((group) => (
        <div
          key={group[0].id}
          className="border-border flex items-center gap-0.5 border-l pl-1 first:border-l-0 first:pl-0"
        >
          {group.map(({ id, Icon }) => {
            const label = markdownToolbarLabel(tr, id);
            return (
              <Tooltip key={id}>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="minimal"
                      aria-label={label}
                      className="alepha-md-toolbar-button hover:bg-hover hover:text-accent-foreground dark:hover:bg-hover"
                      onMouseDown={(event) => {
                        event.preventDefault();
                        markdownCommands[id](props.view);
                      }}
                    >
                      <Icon className="size-3" />
                    </Button>
                  }
                />
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      ))}
    </div>
  );
};
