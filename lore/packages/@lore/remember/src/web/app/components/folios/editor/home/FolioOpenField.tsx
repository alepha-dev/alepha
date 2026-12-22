import { cn } from "@alepha/ui";
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@alepha/ui/command";
import { formatReference } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Plus } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";

import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import FolioIcon from "../../FolioIcon.tsx";
import { folioIconKind } from "../../folioIconKind.ts";
import { directoryTrail } from "../header/folioPath.ts";
import {
  type FolioCreateTarget,
  folioCreateTarget,
  matchFolios,
} from "./folioOpenTarget.ts";

export interface FolioOpenFieldProps {
  onOpen: (folio: FolioTreeEntry) => void;
  /**
   * Absent for a reader who may not write: the field then only opens.
   */
  onCreate?: (target: FolioCreateTarget) => void;
  className?: string;
}

type Choice =
  | { kind: "open"; folio: FolioTreeEntry; place: string }
  | { kind: "create"; target: FolioCreateTarget };

const MAX_HITS = 8;

/**
 * One field to open a folio by its name, or to create it when there is none
 * (#Q5964). Creating is the last row, so Enter opens whatever was found.
 */
const FolioOpenField = (props: FolioOpenFieldProps): ReactElement => {
  const { tr } = useI18n();
  const [folios] = useStore(userFoliosAtom);
  const [directories] = useStore(projectDirectoriesAtom);
  const [query, setQuery] = useState("");
  const { onCreate } = props;

  const choices = useMemo<Choice[]>(() => {
    const found = matchFolios(folios, directories, query, MAX_HITS).map(
      (folio): Choice => ({
        kind: "open",
        folio,
        place: directoryTrail(directories, folio.directoryId)
          .map((d) => d.name)
          .join("/"),
      }),
    );
    const target = onCreate && folioCreateTarget(directories, query);
    return target ? [...found, { kind: "create", target }] : found;
  }, [folios, directories, query, onCreate]);

  const choose = (choice: Choice) => {
    setQuery("");
    if (choice.kind === "open") props.onOpen(choice.folio);
    else onCreate?.(choice.target);
  };

  const listed = query.trim() !== "";
  const label = tr(onCreate ? "folios.home.open" : "folios.home.open-only");

  return (
    <Command
      items={choices}
      mode="none"
      itemToStringValue={(choice: Choice) =>
        choice.kind === "open" ? choice.folio.title : choice.target.title
      }
      value={query}
      onValueChange={(next, details) => {
        // Taking a row would write its title in the field.
        if (details.reason !== "item-press") setQuery(String(next));
      }}
      className={cn(
        "h-auto border shadow-lg",
        // `CommandInput` leaves its foot to the list under it: with no list,
        // the field takes that room itself, so it sits centred (#Q6159).
        !listed && "[&>[data-slot=command-input-wrapper]]:pb-1",
        props.className,
      )}
    >
      <CommandInput
        placeholder={label}
        aria-label={label}
        data-testid="folio-open-field"
        onKeyDown={(event) => {
          if (event.key === "Escape") setQuery("");
        }}
      />
      {listed && (
        <CommandList className="p-1">
          {(choice: Choice) =>
            choice.kind === "open" ? (
              <CommandItem
                key={choice.folio.id}
                value={choice}
                // The row's own check mark has no use here.
                className="[&>svg:last-child]:hidden"
                onClick={() => choose(choice)}
              >
                <FolioIcon kind={folioIconKind(choice.folio)} />
                <span className="truncate">{choice.folio.title}</span>
                <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
                  {choice.place}
                </span>
                <span className="folio-mono text-muted-foreground text-[11px]">
                  {formatReference("folio", choice.folio.shortId)}
                </span>
              </CommandItem>
            ) : (
              <CommandItem
                key="create"
                value={choice}
                data-testid="folio-open-create"
                onClick={() => choose(choice)}
              >
                <Plus />
                <span className="truncate">
                  {tr("folios.home.create", { args: [query.trim()] })}
                </span>
              </CommandItem>
            )
          }
        </CommandList>
      )}
    </Command>
  );
};

export default FolioOpenField;
