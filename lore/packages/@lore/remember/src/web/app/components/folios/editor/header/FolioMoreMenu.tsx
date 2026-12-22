import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@alepha/ui";
import type { MarkdownEditorMode } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Ellipsis } from "lucide-react";
import { Fragment, type ReactElement } from "react";

import { folioTextSizeAtom } from "../../../../atoms/folioTextSizeAtom.ts";
import type { FolioActionHandlers } from "../useFolioActions.ts";
import {
  type FolioActionState,
  type FolioMenuEntry,
  type FolioMenuItem,
  folioActionDisabledReason,
  folioMenuSections,
  folioShortcutGlyph,
  isFolioActionEnabled,
} from "./folioMenuModel.ts";

export interface FolioMoreMenuProps {
  handlers: FolioActionHandlers;
  state: FolioActionState;
  /**
   * Which face the document shows, so a glyph is not advertised for a key
   * the editor has taken over. Absent on `/folios`, which has no document.
   */
  mode?: MarkdownEditorMode;
}

/**
 * The folio header's one menu (#Q5963), in place of the menubar. Labels,
 * shortcuts, order and availability all come from `folioMenuModel`.
 */
const FolioMoreMenu = (props: FolioMoreMenuProps): ReactElement => {
  const { tr } = useI18n();
  const [textSize, setTextSize] = useStore(folioTextSizeAtom);
  const { state } = props;

  const labelKeyFor = (item: FolioMenuItem): string => {
    // A table leaves as CSV (#Q3514), a file as itself.
    if (item.id === "folio.export" && state.isTable) {
      return "folios.editor.action.export-csv";
    }
    if (item.id === "folio.export" && state.isFile) {
      return "folios.file.download";
    }
    const alternate =
      (item.id === "folio.keep" && state.isNew) ||
      (item.id === "folio.pin" && state.isPinned) ||
      (item.id === "folio.encrypt" && state.isProtected);
    return alternate
      ? (item.alternateLabelKey ?? item.labelKey)
      : item.labelKey;
  };

  const renderEntry = (entry: FolioMenuEntry, index: number): ReactElement => {
    if ("separator" in entry) {
      return <DropdownMenuSeparator key={`separator-${index}`} />;
    }
    if ("radio" in entry) {
      return (
        <DropdownMenuSub key={entry.radio.id}>
          <DropdownMenuSubTrigger>
            {tr(entry.radio.labelKey)}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {/* Strings on both sides: Base UI compares the group's value
                with each item's by identity. */}
            <DropdownMenuRadioGroup
              value={String(textSize.level)}
              onValueChange={(value) => setTextSize({ level: Number(value) })}
            >
              {entry.radio.options.map((option) => (
                <DropdownMenuRadioItem
                  key={option.value}
                  value={String(option.value)}
                >
                  {tr(option.labelKey)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      );
    }
    const reason = folioActionDisabledReason(entry.id, state);
    const glyph = state.phone
      ? undefined
      : folioShortcutGlyph(entry, props.mode);
    return (
      <DropdownMenuItem
        key={entry.id}
        variant={entry.danger ? "destructive" : "default"}
        disabled={!isFolioActionEnabled(entry.id, state)}
        onClick={() => void props.handlers[entry.id]()}
      >
        {tr(labelKeyFor(entry))}
        {reason && (
          <span className="text-muted-foreground ms-auto ps-4 text-xs">
            {tr(reason)}
          </span>
        )}
        {glyph && <DropdownMenuShortcut>{glyph}</DropdownMenuShortcut>}
      </DropdownMenuItem>
    );
  };

  const sections = folioMenuSections(state);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="minimal"
            size="icon-sm"
            data-testid="folio-more"
            aria-label={tr("folios.header.more")}
            title={tr("folios.header.more")}
          />
        }
      >
        <Ellipsis className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {sections.map((section, index) => {
          const previous = sections[index - 1];
          const apart = previous && !(previous.labelKey && section.labelKey);
          return (
            <Fragment key={section.id}>
              {apart && <DropdownMenuSeparator />}
              {section.labelKey ? (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    {tr(section.labelKey)}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="min-w-52">
                    {section.entries.map(renderEntry)}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ) : (
                section.entries.map(renderEntry)
              )}
            </Fragment>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default FolioMoreMenu;
