import { ContextMenuItem } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Lock, LockOpen } from "lucide-react";
import { type ReactElement, use } from "react";

import type { FolioTreeNode } from "./folioTreeNodes.ts";
import { FolioTreeOpenFolioContext } from "./FolioTreeOpenFolioContext.ts";
import type { FolioTreeCommands } from "./useFolioTreeModel.ts";

export interface FolioTreeProtectionMenuItemProps {
  node: FolioTreeNode;
  commands: FolioTreeCommands;
  onOpen: () => void;
}

/**
 * Encrypt on an unprotected text folio, Unlock on a protected one; the file
 * doc of `FolioTreeContextMenu` says why each is offered and how.
 *
 * ⚠️ The open folio is read from the context, never from a prop: a prop would
 * freeze inside a memoised row, and a menu that does not know its folio is
 * open runs the encrypt the editor then undoes.
 */
const FolioTreeProtectionMenuItem = (
  props: FolioTreeProtectionMenuItemProps,
): ReactElement | null => {
  const { tr } = useI18n();
  const open = use(FolioTreeOpenFolioContext);
  const node = props.node;
  const isOpen = node.id === open.id;

  // The matching item on a protected folio (#Q3423): Unlock opens it, where
  // the locked panel asks for the passphrase. Not a decrypt in place: the
  // tree holds only ciphertext.
  if (node.data.kind === "protected") {
    if (isOpen) return null;
    return (
      <ContextMenuItem onClick={props.onOpen}>
        <LockOpen className="size-4" />
        {tr("folios.protected.unlock")}
      </ContextMenuItem>
    );
  }

  if (node.data.kind !== "folio" || node.data.table || node.data.file) {
    return null;
  }
  const encrypt = isOpen
    ? open.encrypt
    : () => props.commands.beginEncrypt(node);
  if (!encrypt) return null;
  return (
    <ContextMenuItem onClick={() => encrypt()}>
      <Lock className="size-4" />
      {tr("folios.editor.tree.encrypt")}
    </ContextMenuItem>
  );
};

export default FolioTreeProtectionMenuItem;
