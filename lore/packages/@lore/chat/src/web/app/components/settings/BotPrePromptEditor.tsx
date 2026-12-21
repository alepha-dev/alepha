import {
  MarkdownEditor,
  type MarkdownEditorMode,
  MarkdownModeToggle,
} from "@lore/core/web";
import { useState } from "react";

export interface BotPrePromptEditorProps {
  value?: unknown;
  onChange?: (value: unknown) => void;
  /**
   * Shown to a reader who may not change the bot: rendered, never edited.
   */
  readOnly?: boolean;
}

/**
 * The pre-prompt's Markdown editor, tall enough for a playbook and bounded
 * to half the viewport, with the edit and view toggle in its corner as the
 * release description has it.
 */
const BotPrePromptEditor = (props: BotPrePromptEditorProps) => {
  const [chosen, setMode] = useState<MarkdownEditorMode>("edit");
  const mode = props.readOnly ? "view" : chosen;
  return (
    <div className="relative" data-testid="bot-preprompt">
      {!props.readOnly && (
        <MarkdownModeToggle
          mode={mode}
          onChange={setMode}
          iconOnly
          className="absolute top-1.5 right-1.5 z-10 border bg-transparent"
        />
      )}
      {/* Bounded: a long playbook scrolls here, not the whole page. */}
      <div className="max-h-[60dvh] overflow-y-auto rounded-lg">
        <MarkdownEditor
          value={typeof props.value === "string" ? props.value : ""}
          onChange={(next) => props.onChange?.(next)}
          mode={mode}
          readOnly={props.readOnly}
          lineNumbers={false}
          minHeight={320}
        />
      </div>
    </div>
  );
};

export default BotPrePromptEditor;
