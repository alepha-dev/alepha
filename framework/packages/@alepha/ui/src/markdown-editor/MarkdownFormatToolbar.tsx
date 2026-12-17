import type { EditorView } from "@codemirror/view";
import { useI18n } from "alepha/react/i18n";

import { Button } from "../core/Button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../core/Tooltip.tsx";
import { markdownCommands } from "./markdownCommands.ts";
import {
  MARKDOWN_TOOLBAR_GROUPS,
  markdownToolbarLabel,
} from "./markdownToolbarActions.ts";

import "./MarkdownEditor.css";
import { MarkdownToolbarBand } from "./MarkdownToolbarBand.tsx";

export interface MarkdownFormatToolbarProps {
  /**
   * Live CodeMirror view that toolbar buttons dispatch commands against.
   */
  view: EditorView;
  /**
   * Pull the bar out to the framed editor's edges.
   */
  flush?: boolean;
}

/**
 * Fixed formatting toolbar mounted above a markdown editor in edit mode.
 */
export const MarkdownFormatToolbar = (props: MarkdownFormatToolbarProps) => {
  const { tr } = useI18n();

  return (
    <MarkdownToolbarBand flush={props.flush}>
      <div
        data-testid="markdown-format-toolbar"
        role="toolbar"
        className="flex flex-wrap items-center gap-0.5"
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
                        className="alepha-md-toolbar-button text-muted-foreground hover:text-foreground"
                        onMouseDown={(event) => {
                          event.preventDefault();
                          markdownCommands[id](props.view);
                        }}
                      >
                        <Icon className="size-3.5" />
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
    </MarkdownToolbarBand>
  );
};
