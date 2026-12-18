import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@alepha/ui";
import type { RowActionContext, RowActionEntry } from "@alepha/ui/table";

export interface CoverageGapPromptEntryProps {
  entry: RowActionEntry<void>;
}

const CoverageGapPromptEntry = (props: CoverageGapPromptEntryProps) => {
  const { entry } = props;
  const Icon = entry.icon;
  if ("children" in entry) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          {Icon && <Icon className="me-2 size-4" />}
          {entry.label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {entry.children.map((child, index) => (
            <CoverageGapPromptEntry key={index} entry={child} />
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  const hint = entry.hint?.(undefined);
  return (
    <DropdownMenuItem
      disabled={entry.disabled?.(undefined)}
      onClick={() => entry.onClick(undefined, NO_ROW_CONTEXT)}
    >
      {Icon && <Icon className="me-2 size-4" />}
      {entry.label}
      {hint ? (
        <span className="text-muted-foreground ms-auto ps-3 text-xs">
          {hint}
        </span>
      ) : null}
    </DropdownMenuItem>
  );
};

/**
 * A gap row is no table row: the pins' entries read nothing of it.
 */
const NO_ROW_CONTEXT = {
  refresh: () => {},
  clearSelection: () => {},
} as unknown as RowActionContext;

export default CoverageGapPromptEntry;
