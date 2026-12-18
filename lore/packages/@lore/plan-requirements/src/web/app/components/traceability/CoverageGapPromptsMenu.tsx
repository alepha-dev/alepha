import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@alepha/ui";
import type { RowActionEntry } from "@alepha/ui/table";
import { SquareTerminal } from "lucide-react";

import CoverageGapPromptEntry from "./CoverageGapPromptEntry.tsx";

export interface CoverageGapPromptsMenuProps {
  label: string;
  entries: RowActionEntry<void>[];
}

/**
 * A gap row's pins (#Q4752, #Q5582): the prompts menu of the row's item, its prompts
 * each a submenu holding Copy and Run, as a table row's Prompts group
 * draws them. Nothing when nothing is pinned on the item's view.
 */
const CoverageGapPromptsMenu = (props: CoverageGapPromptsMenuProps) => {
  // The one Prompts group `rowGroup` answers: its prompts are the menu.
  const entries = props.entries.flatMap((it) =>
    "children" in it ? it.children : [it],
  );
  if (entries.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="minimal"
            size="icon"
            className="size-6"
            aria-label={props.label}
            title={props.label}
          />
        }
      >
        <SquareTerminal className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {entries.map((entry, index) => (
          // By position: two prompts may share a title (a duplicate).
          <CoverageGapPromptEntry key={index} entry={entry} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default CoverageGapPromptsMenu;
