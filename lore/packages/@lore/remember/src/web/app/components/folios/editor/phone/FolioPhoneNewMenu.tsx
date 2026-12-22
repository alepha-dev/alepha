import { useDialog } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import type { ReactElement } from "react";

import type { FolioTreeActions } from "../tree/FolioTree.tsx";
import FolioTreeNewMenu from "../tree/FolioTreeNewMenu.tsx";

export interface FolioPhoneNewMenuProps {
  actions: FolioTreeActions;
  /**
   * Where it creates: the project's root when absent.
   */
  directoryId?: string;
}

/**
 * The phone's `+`: the tree's own menu, in the directory on screen. A new
 * directory is named first, since there is no tree to rename it in.
 */
const FolioPhoneNewMenu = (props: FolioPhoneNewMenuProps): ReactElement => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const { actions, directoryId } = props;

  const createDirectory = async (): Promise<void> => {
    const name = await dialog.prompt({
      title: tr("folios.editor.tree.new-directory"),
      label: tr("folios.phone.directory-name"),
    });
    if (name?.trim()) actions.createDirectory(directoryId, name.trim());
  };

  return (
    <FolioTreeNewMenu
      commands={{
        createFolio: () => actions.createFolio(directoryId),
        createTable: () => actions.createTable(directoryId),
        createCalendar: () => actions.createCalendar(directoryId),
        createDirectory,
      }}
      onUpload={() => actions.upload(directoryId)}
    />
  );
};

export default FolioPhoneNewMenu;
