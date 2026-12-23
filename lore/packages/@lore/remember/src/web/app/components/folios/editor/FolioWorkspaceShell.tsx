import { PaneResizer, useIsMobile } from "@alepha/ui";
import { currentProjectAtom, preloadMarkdownEditor } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useRouter, useRouterState } from "alepha/react/router";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import {
  type FolioDocumentEncrypt,
  FolioWorkspaceShellContext,
  type FolioWorkspaceShellValue,
} from "./FolioWorkspaceShellContext.ts";
import type { FolioInspectorTab } from "./inspector/FolioInspector.tsx";
import FolioTree, { type FolioTreeActions } from "./tree/FolioTree.tsx";
import {
  TREE_DEFAULT_WIDTH,
  TREE_MAX_WIDTH,
  TREE_MIN_WIDTH,
  useFolioPanes,
} from "./useFolioPanes.ts";

export interface FolioWorkspaceShellProps {
  /**
   * The folio the document side is showing, for the tree's highlight.
   * Absent on `/folios` and on the create page.
   */
  currentFolioId?: string;
  /**
   * The document side: the empty state, or the page `NestedView` renders.
   */
  children: ReactNode;
}

/**
 * The folio workspace's frame: the folio tree and the pane state the document side reads (tree and inspector open,
 * focus mode, the inspector's active tab).
 *
 * ## ⚠️ It lives in the `/folios` LAYOUT, and that is the whole design
 *
 * A page remounts when its params change (#Q2349): `/folios/12` to
 * `/folios/13` tears down the `projectFoliosFolio` page and builds a new one.
 * Everything that must outlive a folio switch therefore sits here, in
 * `FoliosLayout`, which has no param and is never remounted inside `/folios`:
 *
 * - the tree, with its scroll position, its inline rename and its one-time
 *   seed (collapse also survives leaving `/folios`, through
 *   `folioTreeCollapsedAtom`);
 * - the inspector's active tab, and focus mode, which is a plain `useState`
 *   in `useFolioPanes`.
 *
 * Before #Q2349 this state sat in the page and survived only because the
 * router did not remount on a param change, while `/folios` to a folio and
 * `/folios/new` to the new folio each crossed a component boundary and lost
 * it. Hoisted, those two survive as well, which retired the atom that used
 * to carry a just-created folio's inline rename across the second one.
 *
 * The document side reads the shell through `FolioWorkspaceShellContext`:
 * it is rendered by a child page on the other side of a `NestedView`, so
 * props cannot reach it.
 *
 * The tree stays MOUNTED while its pane is hidden (a `hidden` class, not a
 * conditional): unmounting it would drop its state and re-run its fallback
 * fetch every time the pane is reopened. `useFolioPanes` decides whether each
 * pane is a column or an overlay drawer (below 1024px the tree floats over the
 * document, below 1280px the inspector does); only the wrapper's positioning
 * changes at those breakpoints.
 */
const FolioWorkspaceShell = (props: FolioWorkspaceShellProps): ReactElement => {
  const [project] = useStore(currentProjectAtom);
  const router = useRouter();
  const panes = useFolioPanes();
  const phone = useIsMobile();
  const [inspectorTab, setInspectorTab] =
    useState<FolioInspectorTab>("outline");
  // Published by `FolioTree` once its model exists. `undefined` for the one
  // frame before that effect runs, and whenever the project has not loaded.
  const [treeActions, setTreeActions] = useState<FolioTreeActions>();
  // The other way: what the open document offers the tree. `undefined` while
  // nothing is open, and while the folio is loading, protected, or one that
  // cannot be encrypted.
  const [documentEncrypt, setDocumentEncrypt] =
    useState<FolioDocumentEncrypt>();
  const publishEncrypt = useCallback((action: FolioDocumentEncrypt) => {
    setDocumentEncrypt(action);
    // Only its own: on a folio switch the next document may have published
    // before this one leaves.
    return () =>
      setDocumentEncrypt((current) =>
        current === action ? undefined : current,
      );
  }, []);

  // `/folios?dir=<shortId>` - the breadcrumb's directory segments and the
  // tree's own Open / Open in new tab both build that link.
  //
  // Read off the URL here rather than resolved in the route loader: the tree
  // already holds the directory list the shortId resolves against, so a
  // loader round-trip would buy nothing, and this way the parameter also
  // works on a navigation that does not re-run the loader.
  const routerState = useRouterState();
  const dirParam = Number.parseInt(String(router.query.dir ?? ""), 10);
  const revealDirectoryShortId = Number.isFinite(dirParam)
    ? dirParam
    : undefined;

  // Start fetching the editor chunk as soon as the workspace mounts, rather
  // than when something first renders the editor. It matters most on the
  // empty `/folios`, where the next click is almost certainly a folio.
  useEffect(() => {
    preloadMarkdownEditor();
  }, []);

  const shell = useMemo<FolioWorkspaceShellValue>(
    () => ({
      panes,
      inspectorTab,
      setInspectorTab,
      treeActions,
      publishEncrypt,
    }),
    [panes, inspectorTab, treeActions, publishEncrypt],
  );

  // Three states, not two: hidden, a column (a `relative` wrapper, so the
  // shared `PaneResizer` sits on its edge and draws its border), or an
  // overlay drawer floating over the document on a viewport too narrow for a
  // third column. The tree stays MOUNTED through all three.
  // On a phone it is never drawn: the browse screens take its place, and
  // create through the actions it publishes (#Q5966).
  const treeClassName =
    phone || !panes.treeOpen
      ? "hidden"
      : panes.treeDrawer
        ? "bg-background absolute top-0 bottom-0 left-0 z-20 flex shadow-lg"
        : // `relative`, for the resize handle positioned on its edge.
          "relative flex min-h-0 flex-none";

  return (
    <FolioWorkspaceShellContext value={shell}>
      {/* `min-w-0 flex-1` is not decoration. `FoliosLayout` puts this inside
          a ROW flex container, where a flex item defaults to `flex: 0 1 auto`
          (sized to its content, never stretched). Without it the workspace
          ended ~260px short of the content area's right edge at a wide
          viewport. `min-w-0` then lets it shrink below its content's
          intrinsic width instead of overflowing. */}
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1">
          {project && (
            <div className={treeClassName}>
              <FolioTree
                projectId={project.id}
                projectSlug={project.slug}
                currentFolioId={props.currentFolioId}
                onEncryptCurrentFolio={
                  documentEncrypt?.folioId === props.currentFolioId
                    ? documentEncrypt?.start
                    : undefined
                }
                revealDirectoryShortId={revealDirectoryShortId}
                atHome={
                  routerState.name === "projectFolios" &&
                  revealDirectoryShortId === undefined
                }
                width={panes.treeWidth}
                onCollapse={panes.toggleTree}
                onActions={setTreeActions}
              />
              {/* Inside the wrapper so the handle travels with the pane and
                  disappears along with it. */}
              <PaneResizer
                width={panes.treeWidth}
                onResize={panes.setTreeWidth}
                onWidth={panes.setTreeWidth}
                minWidth={TREE_MIN_WIDTH}
                maxWidth={TREE_MAX_WIDTH}
                defaultWidth={TREE_DEFAULT_WIDTH}
              />
            </div>
          )}
          {props.children}
        </div>
      </div>
    </FolioWorkspaceShellContext>
  );
};

export default FolioWorkspaceShell;
