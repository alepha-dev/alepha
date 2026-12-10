import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
} from "../core/DropdownMenu.tsx";
import { Kbd } from "../core/Kbd.tsx";
import type { RowAction, RowActionContext } from "./dataTableTypes.ts";

export interface DataTableRowActionItemProps<T> {
  action: RowAction<T>;
  item: T;
  ctx: RowActionContext;
}

/**
 * One menu entry, wherever it sits: at the top level of the row menu or
 * inside a group's submenu. Both render the same way, which is what keeps a
 * `checked` entry from behaving differently depending on where it was put.
 */
export const DataTableRowActionItem = <T,>(
  props: DataTableRowActionItemProps<T>,
) => {
  const { action, item, ctx } = props;
  const Icon = action.icon;
  const disabled = action.disabled?.(item);
  const hint = action.hint?.(item);
  const shortcut = action.shortcut?.(item);
  // Both trail the label, pushed to the end together: the first of them
  // takes the `ms-auto`.
  const note =
    hint || shortcut ? (
      <span className="ms-auto flex items-center gap-2 ps-3">
        {hint && <span className="text-muted-foreground text-xs">{hint}</span>}
        {shortcut && <Kbd data-slot="row-action-shortcut">{shortcut}</Kbd>}
      </span>
    ) : null;
  if (action.checked) {
    return (
      <DropdownMenuCheckboxItem
        // Controlled with no `onCheckedChange`: the write is `onClick`, and
        // the state comes back from the row on the next render. Letting the
        // primitive toggle itself would show a check for a write that has
        // not landed, and would uncheck the current value when it is picked
        // again.
        checked={action.checked(item)}
        disabled={disabled}
        onClick={() => action.onClick(item, ctx)}
      >
        {Icon && <Icon className="me-2 size-4" />}
        {action.label}
        {note}
      </DropdownMenuCheckboxItem>
    );
  }
  return (
    <DropdownMenuItem
      disabled={disabled}
      onClick={() => action.onClick(item, ctx)}
      variant={action.destructive ? "destructive" : undefined}
    >
      {Icon && <Icon className="me-2 size-4" />}
      {action.label}
      {note}
    </DropdownMenuItem>
  );
};
