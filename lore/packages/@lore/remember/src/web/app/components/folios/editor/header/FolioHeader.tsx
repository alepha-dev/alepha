import { Button, cn } from "@alepha/ui";
import type { MarkdownEditorMode } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Download, PanelLeftOpen, PanelRightOpen, Pin } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { FolioActionHandlers } from "../useFolioActions.ts";
import {
  type FolioActionState,
  isFolioActionEnabled,
} from "./folioMenuModel.ts";
import FolioMoreMenu from "./FolioMoreMenu.tsx";

export interface FolioHeaderProps {
  handlers: FolioActionHandlers;
  state: FolioActionState;
  mode?: MarkdownEditorMode;
  /**
   * What the page shows: a folio's path, a directory's breadcrumb.
   */
  children?: ReactNode;
  /**
   * Controls ahead of the shared ones: the save status, a listing's own.
   */
  actions?: ReactNode;
  /**
   * True while `folio.save`'s request is in flight, in create mode.
   */
  saving?: boolean;
  dirty?: boolean;
  treeOpen: boolean;
  onToggleTree: () => void;
  /**
   * Absent where there is no inspector: `/folios` with nothing open.
   */
  inspectorOpen?: boolean;
  onToggleInspector?: () => void;
}

/**
 * The document column's header (#Q5963), the height of the tree's and the
 * inspector's beside it. It holds the buttons that bring a hidden pane back,
 * where the pane's own header closes it.
 */
const FolioHeader = (props: FolioHeaderProps): ReactElement => {
  const { tr } = useI18n();
  const { state, handlers } = props;
  const pinLabel = state.isPinned
    ? tr("folios.editor.action.unpin")
    : tr("folios.editor.action.pin");
  const hasPin =
    !state.noFolio &&
    !state.isNew &&
    !state.readOnly &&
    !state.isTable &&
    !state.isFile;

  return (
    <div
      data-slot="folio-header"
      className="border-border flex h-11 flex-none items-center gap-1 border-b px-2"
    >
      {!props.treeOpen && (
        <Button
          type="button"
          size="icon-sm"
          variant="minimal"
          onClick={props.onToggleTree}
          aria-label={tr("folios.editor.tree.expand")}
          title={tr("folios.editor.tree.expand")}
        >
          <PanelLeftOpen className="size-3.5" />
        </Button>
      )}
      {props.children}
      <div className="min-w-0 flex-1" />
      {props.actions}
      {/* Editing a folio saves itself. A new one is created on demand, not
          on the first keystroke, so it keeps its button. */}
      {state.isNew && (
        <Button
          type="button"
          size="sm"
          disabled={!isFolioActionEnabled("folio.save", state) || !props.dirty}
          loading={props.saving}
          onClick={() => void handlers["folio.save"]()}
        >
          {tr("folios.editor.action.save")}
        </Button>
      )}
      {hasPin && (
        <Button
          type="button"
          size="icon-sm"
          variant="minimal"
          aria-pressed={state.isPinned}
          aria-label={pinLabel}
          title={pinLabel}
          className={cn(
            state.isPinned &&
              "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
          )}
          onClick={() => void handlers["folio.pin"]()}
        >
          <Pin className="size-3.5" />
        </Button>
      )}
      {state.isFile && (
        <Button
          type="button"
          size="icon-sm"
          variant="minimal"
          aria-label={tr("folios.file.download")}
          title={tr("folios.file.download")}
          onClick={() => void handlers["folio.export"]()}
        >
          <Download className="size-3.5" />
        </Button>
      )}
      <FolioMoreMenu handlers={handlers} state={state} mode={props.mode} />
      {props.inspectorOpen === false && (
        <Button
          type="button"
          size="icon-sm"
          variant="minimal"
          onClick={props.onToggleInspector}
          aria-label={tr("folios.editor.inspector.expand")}
          title={tr("folios.editor.inspector.expand")}
        >
          <PanelRightOpen className="size-3.5" />
        </Button>
      )}
    </div>
  );
};

export default FolioHeader;
