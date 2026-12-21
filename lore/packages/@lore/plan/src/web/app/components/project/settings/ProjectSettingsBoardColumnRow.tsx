import { Button, Input, cn } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { useSortableItem } from "@alepha/ui/sortable";
import type { KanbanColumnSettings } from "@lore/core/schemas";
import { z } from "alepha";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { GripVertical, Trash2 } from "lucide-react";
import { type KeyboardEvent, useState } from "react";

import type { ColumnKind } from "../../kanban/KanbanColumn.tsx";

export interface ProjectSettingsBoardColumnRowProps {
  name: string;
  disabled: boolean;
  /**
   * Held by the keyboard move.
   */
  picked: boolean;
  onReorderKey: (event: KeyboardEvent<HTMLElement>) => void;
  /**
   * The id of the hint that says how to move a column from the keyboard.
   */
  describedBy: string;
  /**
   * Which lifecycle state this column collapses to. The triple stays the
   * truth; a column only maps onto it (#1227).
   */
  status: Exclude<ColumnKind, "landing">;
  wipLimit?: number;
  onRename: (next: string) => void;
  onDelete: () => void;
  onSettings: (
    patch: Pick<KanbanColumnSettings, "status" | "wipLimit">,
  ) => void;
}

const ProjectSettingsBoardColumnRow = (
  props: ProjectSettingsBoardColumnRowProps,
) => {
  const { tr } = useI18n();
  const [value, setValue] = useState(props.name);

  // `keepDirty: false` so the row follows the saved column: a refused or
  // rolled-back patch leaves `props.status` where it was, and the trigger
  // has to go back with it.
  const statusForm = useForm({
    schema: columnStatusSchema,
    initialValues: { status: props.status },
    keepDirty: false,
    handler: async () => {},
    onChange: (_key, next) =>
      props.onSettings({
        status: next as ProjectSettingsBoardColumnRowProps["status"],
      }),
  });

  // The name is the identity the reorder endpoint speaks in, and it is
  // unique by construction — `addKanbanColumn` / `renameKanbanColumn`
  // refuse a duplicate.
  const item = useSortableItem(props.name, { disabled: props.disabled });
  const { isDragging, isOver } = item;

  return (
    <div
      // One element is both the thing that moves and the thing you drop
      // onto.
      ref={item.ref}
      data-testid="kanban-settings-column"
      data-column-name={props.name}
      style={{ ...item.style, opacity: isDragging ? 0.5 : undefined }}
      className={cn(
        "border-border bg-muted/30 flex items-center gap-2 rounded-md border px-2 py-1.5 max-sm:flex-wrap",
        (isOver || props.picked) && "border-primary",
      )}
    >
      {/*
        Only the grip is the activator: the row holds a text input, and
        making the whole row draggable would swallow every click into it.
        A real <button> rather than the bare icon, both because dnd-kit's
        activator ref wants an HTMLElement and because this is the control
        that reorders the board — it has to be reachable by keyboard.
      */}
      <button
        type="button"
        onPointerDown={item.onPointerDown}
        onKeyDown={props.disabled ? undefined : props.onReorderKey}
        aria-describedby={props.describedBy}
        aria-pressed={props.picked}
        aria-label={tr("project.settings.kanban.columns.reorder")}
        disabled={props.disabled}
        className={cn(
          "text-muted-foreground shrink-0 rounded-sm",
          "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none",
          props.disabled
            ? "cursor-not-allowed"
            : isDragging
              ? "cursor-grabbing"
              : "cursor-grab",
        )}
      >
        <GripVertical className="size-4" />
      </button>
      <Input
        value={value}
        disabled={props.disabled}
        onChange={(e) => setValue(e.currentTarget.value)}
        onBlur={() => {
          if (value !== props.name) props.onRename(value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.currentTarget as HTMLInputElement).blur();
          }
          if (e.key === "Escape") {
            setValue(props.name);
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
        placeholder={tr("project.settings.kanban.columns.placeholder")}
        className="h-8 min-w-0 flex-1 text-sm"
      />
      {/* On a phone the name keeps the first line, with the delete button; the
          status and the limit take the second (#Q5903). */}
      <div className="flex shrink-0 items-center gap-2 max-sm:order-last max-sm:w-full">
        <Control
          input={statusForm.input.status}
          label=""
          disabled={props.disabled}
          inputProps={{
            "data-testid": "kanban-column-status",
            "aria-label": tr("project.settings.kanban.columns.status"),
          }}
          triggerClassName="h-8 text-xs"
          items={[
            {
              value: "draft",
              label: tr("project.settings.kanban.columns.status.draft"),
            },
            {
              value: "todo",
              label: tr("project.settings.kanban.columns.status.todo"),
            },
            {
              value: "in_progress",
              label: tr("project.settings.kanban.columns.status.inProgress"),
            },
            {
              value: "completed",
              label: tr("project.settings.kanban.columns.status.completed"),
            },
          ]}
        />
        <Input
          type="number"
          min={1}
          max={999}
          value={props.wipLimit ?? ""}
          disabled={props.disabled}
          data-testid="kanban-column-wip"
          aria-label={tr("project.settings.kanban.columns.wip")}
          placeholder={tr("project.settings.kanban.columns.wip.none")}
          className="h-8 w-32 text-xs max-sm:w-auto max-sm:min-w-0 max-sm:flex-1"
          onChange={(e) => {
            const raw = Number(e.currentTarget.value);
            props.onSettings({
              wipLimit: Number.isFinite(raw) && raw > 0 ? raw : undefined,
            });
          }}
        />
      </div>
      <Button
        variant="minimal"
        size="sm"
        disabled={props.disabled}
        onClick={props.onDelete}
        aria-label={tr("project.settings.kanban.columns.delete")}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
};

/**
 * The status picker's own one-field form.
 *
 * `z.text()` rather than the lifecycle enum, because the rows are handed to
 * the control as `items`: the four labels are localized, so an enum here
 * would restate the lifecycle without being the list that renders. Required, so
 * a column always maps onto a state.
 */
const columnStatusSchema = z.object({
  status: z.text(),
});

export default ProjectSettingsBoardColumnRow;
