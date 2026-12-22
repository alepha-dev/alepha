import { useIsMobile } from "@alepha/ui";
import { currentProjectAtom } from "@lore/core/web";
import { AlephaError } from "alepha";
import { useClient, useStore } from "alepha/react";
import { useRouter, useRouterState } from "alepha/react/router";
import {
  lazy,
  type ReactElement,
  type ReactNode,
  Suspense,
  use,
  useCallback,
  useMemo,
  useState,
} from "react";

import type { FolioController } from "../../../../../api/controllers/FolioController.ts";
import { projectDirectoriesAtom } from "../../../atoms/projectDirectoriesAtom.ts";
import FolioDirectoryListing from "./document/FolioDirectoryListing.tsx";
import { FolioWorkspaceShellContext } from "./FolioWorkspaceShellContext.ts";
import FolioHeader from "./header/FolioHeader.tsx";
import {
  type FolioActionState,
  folioMenuItems,
} from "./header/folioMenuModel.ts";
import { useFolioShortcuts } from "./header/useFolioShortcuts.ts";
import FolioHome from "./home/FolioHome.tsx";
import FolioPhoneBrowse from "./phone/FolioPhoneBrowse.tsx";
import FolioPhoneDirectory from "./phone/FolioPhoneDirectory.tsx";
import FolioPhoneGraph from "./phone/FolioPhoneGraph.tsx";
import type { FolioActionHandlers } from "./useFolioActions.ts";

/**
 * Folio ▸ Recently deleted… (#Q3698), loaded when it opens: on the empty
 * state too, which is where a reader lands right after deleting a folio.
 */
const FolioRecentlyDeletedDialog = lazy(
  () => import("./document/FolioRecentlyDeletedDialog.tsx"),
);
export interface FolioWorkspaceEmptyProps {}

/**
 * No document, so nothing can be new, locked, protected or pinned: the only
 * flag that means anything here is `noFolio`, and it is the one
 * `isFolioActionEnabled` checks first.
 */
const EMPTY_STATE_ACTION_STATE: FolioActionState = {
  noFolio: true,
  locked: false,
  isNew: false,
  dirty: false,
  isProtected: false,
  isPinned: false,
};

/**
 * The document side of `/folios` itself: the tree is open in the shell,
 * nothing is chosen, so there is no editor. The pane lists the directory
 * `?dir=<shortId>` names (`FolioDirectoryListing`); without one it is the
 * project's graph (`FolioHome`, #Q5964) rather than a listing of the root,
 * which only repeated the tree beside it.
 *
 * Distinct from create mode, which has an empty but real document to type
 * into. It renders inside `FolioWorkspaceShell`, from `FoliosLayout`.
 */
const FolioWorkspaceEmpty = (): ReactElement => {
  const shell = use(FolioWorkspaceShellContext);
  if (!shell) {
    throw new AlephaError(
      "FolioWorkspaceEmpty renders inside FolioWorkspaceShell, which FoliosLayout mounts",
    );
  }
  const [project] = useStore(currentProjectAtom);
  const phone = useIsMobile();
  const folioApi = useClient<FolioController>();
  const router = useRouter();
  const [directories] = useStore(projectDirectoriesAtom);
  const treeActions = shell.treeActions;
  const panes = shell.panes;

  // The same read `FolioWorkspaceShell` makes for the tree's reveal; the
  // subscription re-renders on a `?dir` change, which keeps the same page.
  useRouterState();
  const dirParam = Number.parseInt(String(router.query.dir ?? ""), 10);
  const directoryShortId = Number.isFinite(dirParam) ? dirParam : undefined;
  const listedDirectoryId = directories.find(
    (d) => d.shortId === directoryShortId,
  )?.id;

  // The create page, in the listed directory: it reads `?dir` itself. What
  // the listing's New folio opens, as the empty state's button always did.
  const openCreatePage = useCallback(
    (directoryId?: string): void => {
      const shortId = directories.find((d) => d.id === directoryId)?.shortId;
      const path = router.path("projectFoliosNew", {
        params: { projectSlug: project?.slug ?? "" },
      });
      void router.push(shortId === undefined ? path : `${path}?dir=${shortId}`);
    },
    [directories, router, project?.slug],
  );

  // There is no `useFolioActions` here: that hook needs a draft, and there is
  // no document. Only the ids `availableWithoutFolio` marks can fire; the rest
  // are rendered disabled, so their no-op is never reachable and exists only
  // to satisfy the exhaustive handler map.
  const [recentlyDeletedOpen, setRecentlyDeletedOpen] = useState(false);
  const handlers = useMemo<FolioActionHandlers>(() => {
    const noop = (): void => {};
    const map = {} as FolioActionHandlers;
    for (const item of folioMenuItems()) {
      map[item.id] = noop;
    }
    // The menu creates through the tree, inline, in the listed
    // directory. Before the tree publishes, fall back to the create route,
    // the same destination `useFolioActions` uses.
    map["folio.new"] = () =>
      treeActions
        ? treeActions.createFolio(listedDirectoryId)
        : openCreatePage(listedDirectoryId);
    map["folio.newDirectory"] = () =>
      treeActions?.createDirectory(listedDirectoryId);
    map["view.tree"] = () => panes.toggleTree();
    map["view.focus"] = () => panes.toggleFocus();
    map["folio.recentlyDeleted"] = () => setRecentlyDeletedOpen(true);
    return map;
  }, [treeActions, panes, openCreatePage, listedDirectoryId]);

  // The client is asked directly, the same question `useFolioActions` asks.
  const state: FolioActionState = {
    ...EMPTY_STATE_ACTION_STATE,
    readOnly: !folioApi.update.can(),
  };

  // `FolioDocument` binds the shortcuts everywhere else.
  useFolioShortcuts(handlers, state);

  const header = (children?: ReactNode, actions?: ReactNode) => (
    <FolioHeader
      handlers={handlers}
      state={state}
      treeOpen={panes.treeOpen}
      onToggleTree={panes.toggleTree}
      actions={actions}
    >
      {children}
    </FolioHeader>
  );

  const writable = folioApi.create.can() ? treeActions : undefined;
  if (phone && project) {
    return (
      <div className="bg-background flex min-w-0 flex-1 flex-col">
        {directoryShortId !== undefined ? (
          <FolioPhoneDirectory
            projectSlug={project.slug}
            directoryShortId={directoryShortId}
            actions={writable}
          />
        ) : router.query.view === "graph" ? (
          <FolioPhoneGraph projectSlug={project.slug} />
        ) : (
          <FolioPhoneBrowse
            projectId={project.id}
            projectSlug={project.slug}
            actions={writable}
          />
        )}
      </div>
    );
  }

  return (
    <div className="bg-background flex min-w-0 flex-1 flex-col">
      {recentlyDeletedOpen && (
        <Suspense fallback={null}>
          <FolioRecentlyDeletedDialog
            open
            readOnly={state.readOnly}
            onOpenChange={setRecentlyDeletedOpen}
          />
        </Suspense>
      )}
      {directoryShortId === undefined ? (
        project && (
          <FolioHome
            projectId={project.id}
            projectSlug={project.slug}
            handlers={handlers}
            state={state}
            treeOpen={panes.treeOpen}
            onToggleTree={panes.toggleTree}
            actions={writable}
          />
        )
      ) : (
        <FolioDirectoryListing
          projectSlug={project?.slug ?? ""}
          directoryShortId={directoryShortId}
          header={header}
          onCreateFolio={folioApi.create.can() ? openCreatePage : undefined}
          onCreateDirectory={
            writable
              ? (directoryId) => writable.createDirectory(directoryId)
              : undefined
          }
        />
      )}
    </div>
  );
};

export default FolioWorkspaceEmpty;
