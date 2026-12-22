import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import type { ReactElement } from "react";

import type { FolioActionHandlers } from "../useFolioActions.ts";
import {
  type FolioActionState,
  isFolioActionEnabled,
} from "./folioMenuModel.ts";

export interface FolioSaveButtonProps {
  handlers: FolioActionHandlers;
  state: FolioActionState;
  /**
   * True while the save's request is in flight.
   */
  saving?: boolean;
  dirty?: boolean;
}

/**
 * Creates the folio being written. Editing one saves itself; a new one is
 * created on demand, not on the first keystroke, so it keeps its button.
 */
const FolioSaveButton = (
  props: FolioSaveButtonProps,
): ReactElement | undefined => {
  const { tr } = useI18n();
  if (!props.state.isNew) return undefined;

  return (
    <Button
      type="button"
      size="sm"
      disabled={
        !isFolioActionEnabled("folio.save", props.state) || !props.dirty
      }
      loading={props.saving}
      onClick={() => void props.handlers["folio.save"]()}
    >
      {tr("folios.editor.action.save")}
    </Button>
  );
};

export default FolioSaveButton;
