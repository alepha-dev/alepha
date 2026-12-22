import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  useClipboard,
} from "@alepha/ui";
import { formatReference, PublicUrl } from "@lore/core/web";
import { useClient, useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { type RouterPath, useRouter } from "alepha/react/router";
import {
  Copy,
  CopyPlus,
  ExternalLink,
  FilePlus,
  FolderPlus,
  Link2,
  Lock,
  LockOpen,
  Pencil,
  Pin,
  PinOff,
  SquareArrowOutUpRight,
  Trash2,
  Table2,
  CalendarDays,
  Upload,
} from "lucide-react";
import type { ReactElement } from "react";

import type { FolioController } from "../../../../../../api/controllers/FolioController.ts";
import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { directoryTrail, folioPath } from "../header/folioPath.ts";
import type { FolioTreeNode } from "./folioTreeNodes.ts";
import FolioTreeRefreshMenuItem from "./FolioTreeRefreshMenuItem.tsx";
import type { FolioTreeCommands } from "./useFolioTreeModel.ts";
export interface FolioTreeContextMenuProps {
  node: FolioTreeNode;
  commands: FolioTreeCommands;
  projectSlug: string;
  /**
   * The folio open in the document pane, if any. Read for one reason only:
   * Encrypt is withheld for it - see the file doc's section on the stale
   * editor.
   */
  currentFolioId?: string;
  /**
   * Files what the picker answers, in the directory the menu opened on.
   */
  onUpload: (directoryId: string) => void;
}

/**
 * The right-click menu content for one tree row, contents varying by
 * `node.data.kind`. Deliberately does NOT offer "Remove protection" for a
 * protected folio — see the file doc below.
 *
 * `Rename` and `Duplicate` are safe for a protected-and-still-locked folio
 * without needing to unlock it first: rename only ever sends `title`
 * (never `content`), so the server's protected-content guard
 * (`FolioController.update`) never engages, and duplicate copies the
 * ciphertext `content` byte-for-byte rather than decrypting it — see
 * `useFolioTreeModel`'s `duplicateAction` doc.
 *
 * ## Why there is no "Remove protection" item
 *
 * The brief's Step 6 key list includes
 * `folios.editor.tree.remove-protection`, but `useFolioTreeModel`'s
 * interface has no method that could back it: removing protection means
 * writing `protected: false` together with the PLAINTEXT `content`
 * (`FolioController.update`'s own invariant — see
 * `apps/lore/AGENTS.md`'s protection-domain section), and the tree only
 * ever has the ciphertext for an arbitrary node. Sending the ciphertext
 * back as if it were plaintext would corrupt the folio, not declassify it.
 * The document pane's own `useFolioActions` CAN do this correctly, but
 * only for the folio it currently has open and already unlocked in this
 * session (`draft.values.content` is real plaintext there) — a capability
 * this tree has no access to for an arbitrary right-clicked node. Rather
 * than wire a menu item that either does nothing or does something unsafe,
 * this key is left unused; see the task report for the full reasoning.
 *
 * ## Why ENCRYPT is a different case, and IS offered (#Q2114)
 *
 * ⚠️ Do not read the section above as a ruling against this one. Its
 * obstacle is specific and does not apply in this direction: removing
 * protection needs the plaintext the tree does not have, while encrypting
 * starts from an unprotected folio whose content the server stores in the
 * clear and hands over on request. The tree fetches it, encrypts it in the
 * browser, and writes `protected: true` with the ciphertext. Nothing has to
 * be recovered from something the tree cannot read.
 *
 * ## The one folio it is NOT offered for: the one open in the editor
 *
 * `useFolioActions` keeps `isProtected` as LOCAL state, seeded once from
 * `props.folio` and moved only by its own encrypt calls - deliberately, and
 * that file's doc says why at length. A tree-side encrypt does not go
 * through it, so an editor holding that folio would go on believing it is
 * unprotected, and its next `save()` would send `protected: false` with the
 * plaintext draft: the exact shape the server accepts as a deliberate
 * removal. The folio would be silently declassified, seconds after being
 * encrypted, with its revision history already purged by the encrypt.
 *
 * Of the three ways out, this is the cheapest that is certainly correct.
 * Driving the tree action through `useFolioActions` means reaching a hook
 * instance the tree does not have; making `isProtected` observe the row
 * reintroduces exactly the frozen-prop reasoning that file exists to
 * prevent, in the most security-critical file in the app. Withholding the
 * item costs nothing, because the folio is open: its own Folio menu
 * (`folioMenuModel`) carries Encrypt, so the affordance is on screen
 * already.
 */
const FolioTreeContextMenu = (
  props: FolioTreeContextMenuProps,
): ReactElement => {
  const { tr } = useI18n();
  const router = useRouter();
  const publicUrl = useInject(PublicUrl);
  const node = props.node;
  const isDirectory = node.data.kind === "directory";

  const hrefFor = (): RouterPath =>
    isDirectory
      ? `${router.path("projectFolios", { params: { projectSlug: props.projectSlug } })}?dir=${node.data.shortId}`
      : router.path("projectFoliosFolio", {
          params: {
            projectSlug: props.projectSlug,
            shortId: node.data.shortId,
          },
        });

  const handleOpen = (): void => {
    void router.push(hrefFor());
  };

  const handleOpenNewTab = (): void => {
    publicUrl.open(hrefFor());
  };

  const { copy: writeClipboard } = useClipboard();

  // The typed token, `[[#F12]]`, never the title: a title reference is
  // what the purge of epic #32 stops reading, and only a folio row offers
  // this item, so the node's shortId is a folio's.
  const handleCopyWikiLink = (): void => {
    void writeClipboard(`[[${formatReference("folio", node.data.shortId)}]]`);
  };

  const [directories] = useStore(projectDirectoriesAtom);
  const handleCopyPath = (): void => {
    const trail = directoryTrail(
      directories,
      isDirectory ? node.id : node.parentId,
    );
    const path = folioPath(
      props.projectSlug,
      trail,
      isDirectory ? undefined : node.name,
    );
    void writeClipboard(
      isDirectory
        ? path
        : `${path} (${formatReference("folio", node.data.shortId)})`,
    );
  };

  const canWrite = useClient<FolioController>().create.can();

  return (
    <ContextMenuContent>
      <ContextMenuItem onClick={handleOpen}>
        <ExternalLink className="size-4" />
        {tr("folios.editor.tree.open")}
      </ContextMenuItem>
      <ContextMenuItem onClick={handleOpenNewTab}>
        <SquareArrowOutUpRight className="size-4" />
        {tr("folios.editor.tree.open-new-tab")}
      </ContextMenuItem>
      {/* A read, so above the write line and offered to a Viewer too, like
          the header's button (#Q3120). The tree is one request, so
          refreshing a directory IS refreshing the tree: no per-directory
          fetch exists, nor needs to. */}
      {isDirectory && <FolioTreeRefreshMenuItem commands={props.commands} />}
      <ContextMenuItem onClick={handleCopyPath}>
        <Copy className="size-4" />
        {tr("folios.path.copy")}
      </ContextMenuItem>
      {/* ⚠️ Every item below this line writes. A rank without `folio:write`
          gets the two read items and nothing else - a menu of affordances that
          all fail is worse than a short menu. Off the ACTION, so no permission
          string is written here. */}
      {canWrite && <ContextMenuSeparator />}
      {!canWrite ? null : isDirectory ? (
        <>
          <ContextMenuItem onClick={() => props.commands.createFolio(node.id)}>
            <FilePlus className="size-4" />
            {tr("folios.editor.tree.new-text")}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => props.commands.createTable(node.id)}>
            <Table2 className="size-4" />
            {tr("folios.editor.tree.new-table")}
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => props.commands.createCalendar(node.id)}
          >
            <CalendarDays className="size-4" />
            {tr("folios.editor.tree.new-calendar")}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => props.onUpload(node.id)}>
            <Upload className="size-4" />
            {tr("folios.editor.tree.upload")}
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => props.commands.createDirectory(node.id)}
          >
            <FolderPlus className="size-4" />
            {tr("folios.editor.tree.new-directory")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => props.commands.beginRename(node.id)}>
            <Pencil className="size-4" />
            {tr("folios.editor.tree.rename")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            onClick={() => props.commands.remove(node)}
          >
            <Trash2 className="size-4" />
            {tr("folio.action.delete")}
          </ContextMenuItem>
        </>
      ) : (
        <>
          <ContextMenuItem onClick={() => props.commands.beginRename(node.id)}>
            <Pencil className="size-4" />
            {tr("folios.editor.tree.rename")}
          </ContextMenuItem>
          {!node.data.file && (
            <ContextMenuItem onClick={() => props.commands.duplicate(node)}>
              <CopyPlus className="size-4" />
              {tr("folio.action.duplicate")}
            </ContextMenuItem>
          )}
          <ContextMenuItem onClick={handleCopyWikiLink}>
            <Link2 className="size-4" />
            {tr("folios.editor.tree.copy-wiki-link")}
          </ContextMenuItem>
          {!node.data.file && (
            <ContextMenuItem
              disabled={node.data.table === true}
              onClick={() => props.commands.togglePin(node)}
            >
              {node.data.pinned ? (
                <PinOff className="size-4" />
              ) : (
                <Pin className="size-4" />
              )}
              {node.data.pinned
                ? tr("folios.editor.action.unpin")
                : tr("folios.editor.action.pin")}
            </ContextMenuItem>
          )}
          {/* Unprotected folios only, and never the one open in the editor -
              both conditions are the file doc's, and neither is cosmetic. A
              protected row already shows the lock, and its reverse is the
              item that stays absent for the reason above. */}
          {node.data.kind === "folio" &&
            !node.data.table &&
            !node.data.file &&
            node.id !== props.currentFolioId && (
              <ContextMenuItem
                onClick={() => props.commands.beginEncrypt(node)}
              >
                <Lock className="size-4" />
                {tr("folios.editor.tree.encrypt")}
              </ContextMenuItem>
            )}
          {/* The matching item on a protected folio (#Q3423): Unlock opens it,
              where the locked panel asks for the passphrase. Not a decrypt in
              place, for the reason the file doc gives against "Remove
              protection": the tree holds only ciphertext. */}
          {node.data.kind === "protected" &&
            node.id !== props.currentFolioId && (
              <ContextMenuItem onClick={handleOpen}>
                <LockOpen className="size-4" />
                {tr("folios.protected.unlock")}
              </ContextMenuItem>
            )}
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            onClick={() => props.commands.remove(node)}
          >
            <Trash2 className="size-4" />
            {tr("folio.action.delete")}
          </ContextMenuItem>
        </>
      )}
    </ContextMenuContent>
  );
};

export default FolioTreeContextMenu;
