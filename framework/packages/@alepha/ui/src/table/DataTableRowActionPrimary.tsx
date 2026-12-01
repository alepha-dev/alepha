import { Button } from "../core/Button.tsx";
import type {
  RowAction,
  RowActionContext,
  RowActionEntry,
} from "./dataTableTypes.ts";

export interface DataTableRowActionPrimaryProps<T> {
  action: RowAction<T>;
  item: T;
  ctx: RowActionContext;
}

/**
 * A row action marked `primary`: a small outlined button showing its label,
 * after its icon when it has one, red when it is `destructive`.
 */
export const DataTableRowActionPrimary = <T,>(
  props: DataTableRowActionPrimaryProps<T>,
) => {
  const { action } = props;
  const Icon = action.icon;
  return (
    <Button
      type="button"
      size="xs"
      variant="outlined"
      intent={action.destructive ? "danger" : undefined}
      data-row-action-primary=""
      aria-pressed={action.checked ? action.checked(props.item) : undefined}
      disabled={action.disabled?.(props.item)}
      onClick={() => action.onClick(props.item, props.ctx)}
    >
      {Icon ? <Icon className="size-3.5" aria-hidden /> : null}
      {action.label}
    </Button>
  );
};

/**
 * Splits a row's entries into the `primary` actions, drawn as labelled
 * buttons, and the rest, left to the menu or the icon buttons.
 */
export const splitPrimaryRowActions = <T,>(entries: RowActionEntry<T>[]) => {
  const primary: RowAction<T>[] = [];
  const rest: RowActionEntry<T>[] = [];
  for (const entry of entries) {
    if (!("children" in entry) && entry.primary) primary.push(entry);
    else rest.push(entry);
  }
  return { primary, rest };
};
