import { useI18n } from "alepha/react/i18n";
import { Bookmark, BookmarkPlus, Trash2 } from "lucide-react";

import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "../core/DropdownMenu.tsx";
import {
  type DataTableSavedFiltersSource,
  useDataTableSavedFilters,
} from "./useDataTableSavedFilters.ts";

export interface DataTableSavedFiltersListProps {
  source: DataTableSavedFiltersSource;
}

/**
 * What the Presets menu holds: Save preset, then one line per saved preset.
 * The line applies it, the trash icon at its end deletes it. A component of
 * its own, so what is saved is read when the menu opens.
 *
 * The icon is a menu item of its own beside the name, not a button inside its
 * line: the arrow keys, a finger and a screen reader all reach it.
 */
export const DataTableSavedFiltersList = (
  props: DataTableSavedFiltersListProps,
) => {
  const { tr } = useI18n();
  const { sets, canSave, save, load, remove } = useDataTableSavedFilters(
    props.source,
  );

  return (
    <>
      <DropdownMenuItem disabled={!canSave} onClick={() => void save()}>
        <BookmarkPlus className="size-4" />
        {tr("dataTable.saveFilters", { default: "Save preset" })}
      </DropdownMenuItem>
      {sets.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup
            aria-label={tr("dataTable.presets", { default: "Presets" })}
          >
            {sets.map((set) => (
              <div key={set.name} role="none" className="flex items-stretch">
                <DropdownMenuItem
                  className="min-w-0 flex-1"
                  onClick={() => load(set)}
                >
                  <Bookmark className="size-4" />
                  <span className="min-w-0 truncate">{set.name}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  aria-label={tr("dataTable.deletePreset", {
                    default: `Delete preset ${set.name}`,
                    args: [set.name],
                  })}
                  className="text-muted-foreground focus:bg-danger/10 focus:**:text-danger-text! w-7 shrink-0 justify-center max-md:w-11 md:pointer-coarse:size-9"
                  onClick={() => void remove(set)}
                >
                  <Trash2 className="size-4" />
                </DropdownMenuItem>
              </div>
            ))}
          </DropdownMenuGroup>
        </>
      )}
    </>
  );
};
