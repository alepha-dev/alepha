import { useI18n } from "alepha/react/i18n";
import { BookOpen, Pencil } from "lucide-react";

import { Button } from "../core/Button.tsx";
import type { MarkdownEditorMode } from "./MarkdownEditorInner.client.tsx";

export interface MarkdownModeToggleProps {
  mode: MarkdownEditorMode;
  onChange: (mode: MarkdownEditorMode) => void;
  disabled?: boolean;
  /**
   * Render only the icon while preserving the accessible button label.
   */
  iconOnly?: boolean;
  /**
   * Extra classes applied to the button.
   */
  className?: string;
  /**
   * Extra classes applied to the icon.
   */
  iconClassName?: string;
}

/**
 * Button that flips a `MarkdownEditor` between its rendered preview (`view`)
 * and raw markdown (`edit`) faces.
 */
export const MarkdownModeToggle = (props: MarkdownModeToggleProps) => {
  const { tr } = useI18n();
  const editing = props.mode === "edit";
  const label = editing
    ? tr("markdownEditor.mode.preview", { default: "Preview" })
    : tr("markdownEditor.mode.edit", { default: "Edit" });
  const Icon = editing ? BookOpen : Pencil;

  return (
    <Button
      type="button"
      size={props.iconOnly ? "icon-sm" : "xs"}
      variant="minimal"
      className={props.className}
      disabled={props.disabled}
      data-testid="markdown-mode-toggle"
      data-mode={props.mode}
      aria-label={label}
      title={label}
      onClick={() => props.onChange(editing ? "view" : "edit")}
    >
      <Icon className={props.iconClassName ?? "size-3.5"} />
      {!props.iconOnly && label}
    </Button>
  );
};
