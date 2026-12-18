import {
  MarkdownEditor,
  type MarkdownEditorMode,
  MarkdownModeToggle,
} from "@lore/core/web";
import { useState } from "react";

export interface BotDialogPrePromptEditorProps {
  value?: unknown;
  onChange?: (value: unknown) => void;
}

/**
 * The pre-prompt's Markdown editor, tall enough for a playbook and bounded
 * to half the viewport, with the edit and view toggle in its corner as the
 * release description has it.
 */
const BotDialogPrePromptEditor = (props: BotDialogPrePromptEditorProps) => {
  const [mode, setMode] = useState<MarkdownEditorMode>("edit");
  return (
    <div className="relative" data-testid="chat-agent-preprompt">
      <MarkdownModeToggle
        mode={mode}
        onChange={setMode}
        iconOnly
        className="absolute top-1.5 right-1.5 z-10 border bg-transparent"
      />
      {/* Bounded: a long playbook scrolls here, not the whole dialog. */}
      <div className="max-h-[50dvh] overflow-y-auto rounded-lg">
        <MarkdownEditor
          value={typeof props.value === "string" ? props.value : ""}
          onChange={(next) => props.onChange?.(next)}
          mode={mode}
          lineNumbers={false}
          minHeight={320}
        />
      </div>
    </div>
  );
};

export default BotDialogPrePromptEditor;
