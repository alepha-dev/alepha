import { Button, cn, Input } from "@alepha/ui";
import { TREE_ROOT_ID, TreeView } from "@alepha/ui/tree";
import { useI18n } from "alepha/react/i18n";
import { PanelLeftClose, Pin } from "lucide-react";
import {
  lazy,
  type ReactElement,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import FolioIcon from "../../FolioIcon.tsx";
import FolioPassphraseDialog from "../../FolioPassphraseDialog.tsx";
import { pickFiles } from "../../pickFiles.ts";
import { classifyDroppedFolioFiles } from "./folioDropFiles.ts";
import FolioTreeContextMenu from "./FolioTreeContextMenu.tsx";
import FolioTreeDirectoryIcon from "./FolioTreeDirectoryIcon.tsx";
import FolioTreeGraphRow from "./FolioTreeGraphRow.tsx";
import FolioTreeNewMenu from "./FolioTreeNewMenu.tsx";
import { asFolioNode, type FolioTreeData } from "./folioTreeNodes.ts";
import {
  type FolioTreeOpenFolio,
  FolioTreeOpenFolioContext,
} from "./FolioTreeOpenFolioContext.ts";
import FolioTreeRootContextMenu from "./FolioTreeRootContextMenu.tsx";

/**
 * The CSV import dialog (#Q3517), a lazy chunk: the tree loads it only
 * once someone imports.
 */
const FolioCsvImportDialog = lazy(
  () => import("../table/FolioCsvImportDialog.tsx"),
);
import { useFolioTreeModel } from "./useFolioTreeModel.ts";

export interface FolioTreeProps {
  projectId: number;
  projectSlug: string;
  /**
   * Puts the pane away from its own header, the way the inspector's own
   * header closes it (feedback #P2136). `useFolioPanes.toggleTree`, passed
   * down rather than reached for, because the state lives above both panes.
   */
  onCollapse: () => void;
  /**
   * The folio open in the document pane, if any — drives the highlighted
   * row and which ancestor directories auto-expand. `undefined` on the
   * create-mode `/folios/new` page.
   */
  currentFolioId?: string;
  /**
   * Starts the open document's own encrypt, for the menu of that folio's row.
   * Absent when no editor can answer: that row then offers no Encrypt.
   */
  onEncryptCurrentFolio?: () => void;
  /**
   * Pane width in pixels. Owned by `useFolioPanes` so the drag handle's
   * value persists and survives a folio-to-folio navigation, like every
   * other pane preference.
   */
  width: number;
  /**
   * Hands the tree's two creation actions up to the workspace, so the
   * header's menu can drive them on the empty `/folios` state where there is no
   * `useFolioActions` to route them through.
   *
   * A callback rather than hoisting `useFolioTreeModel` into the workspace:
   * the model owns local state the tree needs (`renamingId` — a freshly
   * created directory opens straight into inline rename), so a second
   * instance would create the row and then fail to focus it.
   */
  onActions?: (actions: FolioTreeActions) => void;
  /**
   * `/folios?dir=<shortId>` - open the tree at that directory. Threaded
   * from `FolioWorkspaceShell`, which reads it off the URL; see
   * `UseFolioTreeModelInput.revealDirectoryShortId`.
   */
  revealDirectoryShortId?: number;
  /**
   * `/folios` itself is open: the Graph row is the selected one.
   */
  atHome?: boolean;
}

export interface FolioTreeActions {
  /**
   * `parentId` is the directory to create in; absent creates at the root.
   * The empty workspace's directory listing passes the one it lists.
   */
  createFolio: (parentId?: string, title?: string) => void;
  createTable: (parentId?: string) => void;
  createCalendar: (parentId?: string) => void;
  /**
   * Named already with `name`: the tree does not ask for one.
   */
  createDirectory: (parentId?: string, name?: string) => void;
  /**
   * Opens the file picker and files what is chosen, as a drop there would.
   */
  upload: (parentId?: string) => void;
  addFiles: (files: File[], parentId?: string) => void;
}

/**
 * The folio tree pane: directories + folios, native HTML5 drag & drop, a
 * right-click menu (`FolioTreeContextMenu`) and inline rename. Resizable
 * width (see `width`), a 44px header row (`h-11`, the height of the document
 * and inspector bars beside it) holding the pane's actions, scrolling body.
 *
 * The rows, the indent geometry, the drag zones, the rename input and the
 * memo all live in `@alepha/ui`'s `TreeView` now. What is Lore's is
 * everything this file passes it: the directory emblems, the pin badge, the
 * context menu's verbs, and the model behind them.
 *
 * Its field narrows the tree by name (#Q5963); ⌘K is what searches the text
 * of folios, and quests with them.
 *
 * Mounted from `FolioWorkspaceShell.tsx`, in the `/folios` layout, NOT from
 * the page that remounts per folio: see `useFolioTreeModel`'s file doc for why that
 * placement is load-bearing, not a style choice.
 */
const FolioTree = (props: FolioTreeProps): ReactElement => {
  const { tr } = useI18n();
  const tree = useFolioTreeModel({
    projectId: props.projectId,
    projectSlug: props.projectSlug,
    currentFolioId: props.currentFolioId,
    revealDirectoryShortId: props.revealDirectoryShortId,
  });

  // `tree.commands` is stable for the life of the hook, so this effect can
  // depend on it honestly. It used to need a ref: the model returned fresh
  // function identities every render, so depending on them meant effect
  // re-runs, parent setState, a re-render here, new identities, and a live
  // "Maximum update depth exceeded" loop. The stable facade that makes the
  // shared row's memo hold removed the need for the workaround too.
  const { onActions } = props;
  const { commands, canWrite } = tree;

  const { currentFolioId, onEncryptCurrentFolio } = props;
  const openFolio = useMemo<FolioTreeOpenFolio>(
    () => ({ id: currentFolioId, encrypt: onEncryptCurrentFolio }),
    [currentFolioId, onEncryptCurrentFolio],
  );

  // The root as a drop target, the way the tree judges any folder: a drag
  // over the empty space, or over a root-level folio, lands in the root, and
  // that means something only when the dragged item is not there already.
  const dragged = tree.dragId
    ? tree.rows.find((row) => row.node.id === tree.dragId)?.node
    : undefined;
  const rootAllowed =
    !!dragged && (dragged.declaredParentId ?? dragged.parentId) !== undefined;
  const dropOver = tree.drop
    ? tree.rows.find((row) => row.node.id === tree.drop?.id)?.node
    : undefined;
  const rootTargeted =
    rootAllowed &&
    (tree.drop?.id === TREE_ROOT_ID ||
      (!!dropOver && !dropOver.branch && dropOver.parentId === undefined));

  // OS file drops (#Q3517, #Q5586): `.csv` opens the table import dialog,
  // `.txt` / `.md` / `.markdown` create text folios in the target directory
  // (a directory row imports into it, a folio row into its directory, the
  // empty pane into the root), and any other file becomes a folio of its own
  // (#Q5962).
  const [importing, setImporting] = useState<
    { directoryId?: string; file?: File } | undefined
  >(undefined);
  const [fileOverRoot, setFileOverRoot] = useState(false);
  const dropFiles = (id: string | undefined, files: File[]) => {
    setFileOverRoot(false);
    if (!canWrite) return;
    const node = id
      ? tree.rows.find((row) => row.node.id === id)?.node
      : undefined;
    const directoryId =
      node === undefined
        ? undefined
        : node.data.kind === "directory"
          ? node.id
          : node.parentId;
    addFiles(files, directoryId);
  };
  const addFiles = (files: File[], directoryId?: string) => {
    const { csvFile, textFiles, otherFiles } = classifyDroppedFolioFiles(files);
    if (textFiles.length > 0) {
      void commands.importTextFiles(textFiles, directoryId);
    }
    if (otherFiles.length > 0) {
      void commands.uploadFiles(otherFiles, directoryId);
    }
    if (csvFile) {
      setImporting({ directoryId, file: csvFile });
    }
  };
  const upload = (directoryId?: string) => {
    void pickFiles().then((files) => addFiles(files, directoryId));
  };
  const filesRef = useRef({ upload, addFiles });
  filesRef.current = { upload, addFiles };
  useEffect(() => {
    onActions?.({
      createFolio: (parentId, title) =>
        void commands.createFolio(parentId, title),
      createTable: (parentId) => void commands.createTable(parentId),
      createCalendar: (parentId) => void commands.createCalendar(parentId),
      createDirectory: (parentId, name) =>
        void commands.createDirectory(parentId, name),
      upload: (parentId) => filesRef.current.upload(parentId),
      addFiles: (files, parentId) => filesRef.current.addFiles(files, parentId),
    });
  }, [onActions, commands]);

  return (
    <div
      data-slot="folio-tree"
      style={{ width: props.width }}
      className="flex h-full min-h-0 flex-none flex-col overflow-hidden"
      onDragOver={(event) => {
        if (canWrite && [...event.dataTransfer.types].includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setFileOverRoot(true);
        }
      }}
      onDragOverCapture={(event) => {
        if (!canWrite || ![...event.dataTransfer.types].includes("Files")) {
          return;
        }
        const target =
          event.target instanceof Element
            ? event.target
            : event.target instanceof Node
              ? event.target.parentElement
              : null;
        if (target?.closest('[data-slot="tree-view-row"]')) {
          setFileOverRoot(false);
        }
      }}
      onDragLeave={(event) => {
        if (!fileOverRoot) return;
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.contains(next)) return;
        setFileOverRoot(false);
      }}
      onDrop={(event) => {
        if (![...event.dataTransfer.types].includes("Files")) return;
        event.preventDefault();
        dropFiles(undefined, [...event.dataTransfer.files]);
      }}
    >
      {/* No visible title (#Q3656). The pane control sits at the pane's
          outer edge, the inspector's mirror (#Q3693), and outside `canWrite`:
          a Viewer is as entitled to put the tree away. */}
      <div className="border-border flex h-11 flex-none items-center gap-1 border-b px-2">
        <Button
          type="button"
          size="icon-sm"
          variant="minimal"
          onClick={props.onCollapse}
          aria-label={tr("folios.editor.tree.collapse")}
          title={tr("folios.editor.tree.collapse")}
        >
          <PanelLeftClose className="size-3.5" />
        </Button>
        <Input
          value={tree.filter}
          onChange={(event) => tree.setFilter(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") tree.setFilter("");
            if (event.key !== "Enter" || !tree.filter.trim()) return;
            const first = tree.rows.find(
              (row) => row.node.data.kind !== "directory",
            );
            if (first) commands.select(first.node);
          }}
          placeholder={tr("folios.editor.tree.filter")}
          aria-label={tr("folios.editor.tree.filter")}
          className="h-7 min-w-0 flex-1 px-2 text-[13px]"
        />
        {canWrite && (
          <FolioTreeNewMenu
            commands={commands}
            onUpload={() => upload()}
            onImportCsv={() => setImporting({})}
          />
        )}
      </div>

      {/* `flex flex-col` for the filler below, which takes the space the
          rows leave and is the right-click target for the root. Rows are
          unaffected: a flex item's `min-height` is `auto`, so the tree
          keeps its content height and the container still scrolls. */}
      <div
        className={cn(
          "[&:has([data-drop-root])]:bg-primary/15 flex min-h-0 flex-1 flex-col overflow-y-auto py-1 transition-colors",
          // The root folder is the drop's target: the whole pane lights up,
          // as a file manager lights the folder a file goes in.
          (rootTargeted || fileOverRoot) && "bg-primary/15",
        )}
        // A drag released over the empty space, or between the rows'
        // padding, goes to the root. A row handles its own drop and stops it.
        onDragOver={(event) => {
          if (!tree.dragId) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = rootAllowed ? "move" : "none";
          commands.onDragOver(TREE_ROOT_ID, "inside");
        }}
        onDrop={(event) => {
          if (!tree.dragId) return;
          event.preventDefault();
          void commands.onDrop(TREE_ROOT_ID);
        }}
      >
        <FolioTreeGraphRow
          projectSlug={props.projectSlug}
          selected={props.atHome === true}
        />
        {/* The home page says it itself when there is no folio at all. */}
        {!tree.loading &&
          tree.rows.length === 0 &&
          (tree.filter.trim() !== "" || !props.atHome) && (
            <p className="text-muted-foreground px-3 py-4 text-center text-xs italic">
              {tree.filter.trim()
                ? tr("folios.editor.tree.no-match")
                : tr("folios.editor.tree.empty")}
            </p>
          )}
        <FolioTreeOpenFolioContext value={openFolio}>
          <TreeView<FolioTreeData>
            label={tr("folios.editor.tree.title")}
            rows={tree.rows}
            collapsed={tree.collapsed}
            selectedId={tree.selectedId}
            selectedIds={tree.selectedIds}
            onSelect={(node, options) =>
              commands.select(asFolioNode(node), options)
            }
            // The first click of the burst has opened the folio or toggled the
            // directory already; this only adds the menu's own Rename.
            onDoubleClick={
              canWrite ? (node) => commands.beginRename(node.id) : undefined
            }
            onToggle={commands.toggle}
            renderIcon={(node, state) => {
              const folio = asFolioNode(node);
              if (folio.data.kind === "directory") {
                return (
                  <FolioTreeDirectoryIcon
                    name={folio.name}
                    isCollapsed={state.collapsed}
                  />
                );
              }
              // ⚠️ Theme tokens, not hardcoded hexes. Lore has six themes and
              // a literal pair is wrong in five of them; `--chart-*` was
              // considered and rejected, since it is defined in `@alepha/ui`'s
              // base `:root` / `.dark` only, so it is light/dark aware but NOT
              // theme aware. These are defined once per theme in `main.css` -
              // the directory half lives in `FolioTreeDirectoryIcon`.
              return <FolioIcon kind={folio.data.icon ?? "text"} />;
            }}
            renderTrailing={(node) => {
              const folio = asFolioNode(node);
              return folio.data.pinned ? (
                <Pin className="text-primary size-3 shrink-0" />
              ) : null;
            }}
            renderMenu={(node) => (
              <FolioTreeContextMenu
                node={asFolioNode(node)}
                commands={commands}
                projectSlug={props.projectSlug}
                onUpload={upload}
              />
            )}
            // Dragging a row IS a move, so a reader who may not write does not
            // get to start one.
            draggable={canWrite}
            dragId={tree.dragId}
            drop={tree.drop}
            onDragStart={commands.onDragStart}
            onDragOver={commands.onDragOver}
            onDrop={commands.onDrop}
            onFilesDrop={canWrite ? dropFiles : undefined}
            onDragEnd={commands.onDragEnd}
            renamingId={tree.renamingId}
            onCommitRename={commands.commitRename}
            onCancelRename={commands.cancelRename}
          />
        </FolioTreeOpenFolioContext>
        {/* The empty space below the last row, and its own menu (feedback
            #P2134). A SIBLING of the tree rather than a wrapper around it,
            so a right-click on a row still gets the row's own menu - see
            this component's doc. Behind the same `canWrite` as the header's
            create buttons. */}
        {canWrite && (
          <FolioTreeRootContextMenu commands={commands} onUpload={upload} />
        )}
      </div>

      {/* The tree's own passphrase dialog, and the SAME component the editor
          uses (#Q2114). `requireConfirm` and the encrypt strings come with
          it, including the warning that there is no recovery - which is the
          one thing this flow must not restate in its own words. */}
      {importing && (
        <Suspense fallback={null}>
          <FolioCsvImportDialog
            open
            onOpenChange={(open) => {
              if (!open) setImporting(undefined);
            }}
            target={{ kind: "new", directoryId: importing.directoryId }}
            file={importing.file}
          />
        </Suspense>
      )}

      <FolioPassphraseDialog
        open={tree.encryptingTitle !== undefined}
        onOpenChange={(open) => {
          if (!open) commands.cancelEncrypt();
        }}
        title={tr("folios.protected.encrypt-title")}
        description={tr("folios.protected.encrypt-description")}
        submitLabel={tr("folios.protected.encrypt")}
        requireConfirm
        onSubmit={commands.confirmEncrypt}
      />
    </div>
  );
};

export default FolioTree;
