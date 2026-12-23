import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ArrowDown, ArrowUp, Copy, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { CiEditorOutlineButton } from "./CiEditorOutlineButton.tsx";

export interface CiEditorItemBarProps {
  /**
   * The item's name, as a field.
   */
  children: ReactNode;
  index: number;
  count: number;
  max: number;
  onOutline: () => void;
  onMove: (to: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

/**
 * The line above a job or a step (#Q6208): its name, then what can be done
 * with it. On a phone, also the way back to the outline.
 */
export const CiEditorItemBar = (props: CiEditorItemBarProps) => {
  const { tr } = useI18n();
  const actions = [
    {
      key: "up",
      icon: ArrowUp,
      label: tr("code.ci.editor.moveUp"),
      disabled: props.index === 0,
      onClick: () => props.onMove(props.index - 1),
    },
    {
      key: "down",
      icon: ArrowDown,
      label: tr("code.ci.editor.moveDown"),
      disabled: props.index >= props.count - 1,
      onClick: () => props.onMove(props.index + 1),
    },
    {
      key: "duplicate",
      icon: Copy,
      label: tr("code.ci.editor.duplicate"),
      disabled: props.count >= props.max,
      onClick: props.onDuplicate,
    },
    {
      key: "delete",
      icon: Trash2,
      label: tr("code.ci.editor.delete"),
      disabled: props.count <= 1,
      onClick: props.onDelete,
    },
  ];
  return (
    <div className="flex items-start gap-1">
      <CiEditorOutlineButton onClick={props.onOutline} />
      <div className="mr-1 min-w-0 flex-1">{props.children}</div>
      {actions.map((action) => (
        <Button
          key={action.key}
          type="button"
          variant="minimal"
          size="icon-sm"
          aria-label={action.label}
          title={action.label}
          disabled={action.disabled}
          onClick={action.onClick}
        >
          <action.icon />
        </Button>
      ))}
    </div>
  );
};
