import {
  type TreeDropPosition,
  type TreeSelectOptions,
  type TreeStateCommands,
  useTreeState,
} from "@alepha/ui/tree";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useRouter } from "alepha/react/router";
import { useEffect, useMemo, useRef, useState } from "react";

import type { DirectoryController } from "../../../../../../api/controllers/DirectoryController.ts";
import type { FolioController } from "../../../../../../api/controllers/FolioController.ts";
import { folioTreeCollapsedAtom } from "../../../../atoms/folioTreeCollapsedAtom.ts";
import { folioTreeRefreshingAtom } from "../../../../atoms/folioTreeRefreshingAtom.ts";
import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import { useCoalescedRead } from "../../useCoalescedRead.ts";
import { useFolioChanged } from "../../useFolioChanged.ts";
import {
  buildFolioTree,
  type FolioTreeNode,
  type FolioTreeRow,
  filterFolioTree,
  flattenFolioTree,
} from "./folioTreeNodes.ts";
import { useFolioTreeEncrypt } from "./useFolioTreeEncrypt.ts";
import { useFolioTreeMove } from "./useFolioTreeMove.ts";
import { useFolioTreeMutations } from "./useFolioTreeMutations.ts";

export interface UseFolioTreeModelInput {
  projectId: number;
  projectSlug: string;
  currentFolioId?: string;
  revealDirectoryShortId?: number;
}

export interface FolioTreeVerbs {
  toggle: (id: string) => void;
  select: (node: FolioTreeNode, options?: TreeSelectOptions) => void;
  createFolio: (parentId?: string, title?: string) => Promise<void>;
  createTable: (parentId?: string) => Promise<void>;
  createCalendar: (parentId?: string) => Promise<void>;
  importTextFiles: (files: File[], parentId?: string) => Promise<void>;
  uploadFiles: (files: File[], parentId?: string) => Promise<void>;
  createDirectory: (parentId?: string, name?: string) => Promise<void>;
  remove: (node: FolioTreeNode) => Promise<void>;
  duplicate: (node: FolioTreeNode) => Promise<void>;
  togglePin: (node: FolioTreeNode) => Promise<void>;
  beginEncrypt: (node: FolioTreeNode) => void;
  cancelEncrypt: () => void;
  confirmEncrypt: (passphrase: string) => Promise<string | null>;
  refresh: () => void;
}

export interface FolioTreeCommands extends TreeStateCommands, FolioTreeVerbs {}

const NOTHING_COLLAPSED: ReadonlySet<string> = new Set();

export interface FolioTreeState {
  rows: FolioTreeRow[];
  /**
   * What the header's field narrows the tree to. While it is set every
   * directory shown is open, and the ones the reader closed stay stored.
   */
  filter: string;
  setFilter: (filter: string) => void;
  loading: boolean;
  collapsed: ReadonlySet<string>;
  selectedId?: string;
  selectedIds?: ReadonlySet<string>;
  renamingId?: string;
  dragId?: string;
  drop?: { id: string; position: TreeDropPosition };
  encryptingTitle?: string;
  refreshing: boolean;
  commands: FolioTreeCommands;
  canWrite: boolean;
}

/**
 * Owns the folio tree pane's data + interaction state, delegating rename/drag
 * moves, CRUD mutations, and tree encryption to focused hooks while preserving
 * the stable `implRef` + `commands` facade for `TreeViewRow` memoization
 * (#Q5479).
 */
export const useFolioTreeModel = (
  input: UseFolioTreeModelInput,
): FolioTreeState => {
  const router = useRouter();
  const folioApi = useClient<FolioController>();
  const directoryApi = useClient<DirectoryController>();

  const [folios, setFolios] = useStore(userFoliosAtom);
  const [directories, setDirectories] = useStore(projectDirectoriesAtom);

  const [collapsedState, setCollapsedState] = useStore(folioTreeCollapsedAtom);
  const seededForProject = collapsedState?.projectId === input.projectId;
  const collapsed = useMemo(
    () => new Set(seededForProject ? collapsedState.collapsed : []),
    [collapsedState, seededForProject],
  );
  const writeCollapsed = (next: ReadonlySet<string>): void => {
    setCollapsedState({
      projectId: input.projectId,
      collapsed: [...next],
    });
  };

  const state = useTreeState({
    collapsed: [collapsed, writeCollapsed],
    onRename: (id, name) => renameActionRef.current(id, name),
    onMove: (dragId, targetId, position) =>
      moveRef.current(dragId, targetId, position),
  });
  const { renamingId, dragId, drop } = state;

  const renameActionRef = useRef<(id: string, name: string) => Promise<void>>(
    undefined as never,
  );
  const moveRef = useRef<
    (dragId: string, targetId: string, position: TreeDropPosition) => void
  >(undefined as never);

  const seeded = folios.length > 0 || directories.length > 0;

  const { loading: fetching } = useQuery(
    {
      key: ["folioTree", input.projectId],
      enabled: !seeded,
      staleTime: [30, "seconds"],
      handler: async () => {
        const [folioList, dirList] = await Promise.all([
          folioApi.tree({ params: { projectId: input.projectId } }),
          directoryApi.listAllDirectories({
            params: { projectId: input.projectId },
          }),
        ]);
        return { folios: folioList, directories: dirList };
      },
      onSuccess: (result) => {
        setFolios(result.folios);
        setDirectories(result.directories);
      },
      onError: () => {},
    },
    [input.projectId, folioApi, directoryApi],
  );

  const [, setRefreshing] = useStore(folioTreeRefreshingAtom);
  const refreshAction = useAction<[], void>(
    {
      handler: async () => {
        setRefreshing({ refreshing: true });
        try {
          const [folioList, dirList] = await Promise.all([
            folioApi.tree({ params: { projectId: input.projectId } }),
            directoryApi.listAllDirectories({
              params: { projectId: input.projectId },
            }),
          ]);
          setFolios(folioList);
          setDirectories(dirList);
        } finally {
          setRefreshing({ refreshing: false });
        }
      },
    },
    [
      input.projectId,
      folioApi,
      directoryApi,
      setFolios,
      setDirectories,
      setRefreshing,
    ],
  );

  // The tree is read again when anyone creates, renames, moves or deletes.
  // Quietly: the refresh button's spinner is for a person who asked.
  const treeRead = useAction<[], void>(
    {
      handler: async () => {
        const [folioList, dirList] = await Promise.all([
          folioApi.tree({ params: { projectId: input.projectId } }),
          directoryApi.listAllDirectories({
            params: { projectId: input.projectId },
          }),
        ]);
        setFolios(folioList);
        setDirectories(dirList);
      },
      onError: () => {},
    },
    [input.projectId, folioApi, directoryApi, setFolios, setDirectories],
  );
  const readTreeAgain = useCoalescedRead(() => void treeRead.run());
  useFolioChanged(input.projectId, (frame) => {
    if (!frame || frame.tree) readTreeAgain();
  });

  const tree = useMemo(
    () =>
      buildFolioTree({
        directories,
        folios: folios.map((f) => ({
          id: f.id,
          title: f.title,
          shortId: f.shortId,
          directoryId: f.directoryId,
          pinned: f.pinned,
          protected: f.protected,
          type: f.type,
          file: f.file,
        })),
      }),
    [directories, folios],
  );

  const [filter, setFilter] = useState("");
  const filtering = filter.trim() !== "";
  const shownCollapsed = filtering ? NOTHING_COLLAPSED : collapsed;
  const rows = useMemo(
    () => flattenFolioTree(filterFolioTree(tree, filter), shownCollapsed),
    [tree, filter, shownCollapsed],
  );

  const nodeById = useMemo(() => {
    const map = new Map<string, FolioTreeNode>();
    const walk = (nodes: FolioTreeNode[]): void => {
      for (const node of nodes) {
        map.set(node.id, node);
        if (node.children) walk(node.children);
      }
    };
    walk(tree);
    return map;
  }, [tree]);

  const ancestorDirIds = useMemo(() => {
    const ancestors = new Set<string>();
    if (!input.currentFolioId) return ancestors;
    let cursor = nodeById.get(input.currentFolioId)?.parentId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      ancestors.add(cursor);
      cursor = nodeById.get(cursor)?.parentId;
    }
    return ancestors;
  }, [nodeById, input.currentFolioId]);

  const revealedDirectoryId = useMemo(() => {
    if (input.revealDirectoryShortId === undefined) return undefined;
    return directories.find((d) => d.shortId === input.revealDirectoryShortId)
      ?.id;
  }, [directories, input.revealDirectoryShortId]);

  const expandDirIds = useMemo(() => {
    if (!revealedDirectoryId) return ancestorDirIds;
    const ids = new Set(ancestorDirIds);
    let cursor: string | undefined = revealedDirectoryId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      ids.add(cursor);
      cursor = nodeById.get(cursor)?.parentId;
    }
    return ids;
  }, [ancestorDirIds, nodeById, revealedDirectoryId]);

  useEffect(() => {
    if (seededForProject) return;
    if (directories.length === 0 && folios.length === 0) return;
    const defaultCollapsed = new Set<string>();
    for (const d of directories) {
      if (!expandDirIds.has(d.id)) defaultCollapsed.add(d.id);
    }
    writeCollapsed(defaultCollapsed);
  }, [seededForProject, expandDirIds, directories, folios]);

  const expandSignature = useMemo(
    () => [...expandDirIds].sort().join("|"),
    [expandDirIds],
  );

  const revealedSignatureRef = useRef<string | undefined>(undefined);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;

  useEffect(() => {
    if (!seededForProject) return;
    if (revealedSignatureRef.current === expandSignature) return;
    revealedSignatureRef.current = expandSignature;
    if (expandDirIds.size === 0) return;

    let changed = false;
    const next = new Set(collapsedRef.current);
    for (const id of expandDirIds) {
      if (next.delete(id)) changed = true;
    }
    if (!changed) return;
    writeCollapsed(next);
  }, [expandSignature, seededForProject]);

  const { toggle, expandOne } = state.commands;

  const [range, setRange] = useState<{
    anchorId?: string;
    ids: ReadonlySet<string>;
  }>({ ids: new Set() });

  const select = (node: FolioTreeNode, options?: TreeSelectOptions): void => {
    const anchorId =
      range.anchorId ?? input.currentFolioId ?? revealedDirectoryId;
    if (options?.shift && anchorId !== undefined) {
      const order = rows.map((row) => row.node.id);
      const from = order.indexOf(anchorId);
      const to = order.indexOf(node.id);
      if (from !== -1 && to !== -1) {
        const [low, high] = from < to ? [from, to] : [to, from];
        setRange({ anchorId, ids: new Set(order.slice(low, high + 1)) });
        return;
      }
    }
    setRange({ anchorId: node.id, ids: new Set() });
    if (node.data.kind === "directory") {
      if (!filtering) toggle(node.id);
      return;
    }
    void router.push(
      router.path("projectFoliosFolio", {
        params: { projectSlug: input.projectSlug, shortId: node.data.shortId },
      }),
    );
  };

  const { handleRename, handleMove } = useFolioTreeMove({
    projectId: input.projectId,
    tree,
    nodeById,
    folios,
    setFolios,
    directories,
    setDirectories,
    range,
    clearRange: () => setRange({ anchorId: range.anchorId, ids: new Set() }),
  });

  renameActionRef.current = handleRename;
  moveRef.current = handleMove;

  const {
    createFolio,
    createTable,
    createCalendar,
    importTextFiles,
    uploadFiles,
    createDirectory,
    remove,
    duplicate,
    togglePin,
  } = useFolioTreeMutations({
    projectId: input.projectId,
    projectSlug: input.projectSlug,
    currentFolioId: input.currentFolioId,
    folios,
    setFolios,
    directories,
    setDirectories,
    expandOne,
    beginRename: state.commands.beginRename,
  });

  const { encryptingTitle, beginEncrypt, cancelEncrypt, confirmEncrypt } =
    useFolioTreeEncrypt({
      projectId: input.projectId,
      folios,
      setFolios,
    });

  // What is created has to show, and the filter would hide it.
  const unfiltered =
    <T extends unknown[]>(create: (...args: T) => Promise<void>) =>
    (...args: T): Promise<void> => {
      setFilter("");
      return create(...args);
    };

  const implRef = useRef<FolioTreeVerbs>(undefined as never);
  implRef.current = {
    toggle: (id) => {
      if (!filtering) toggle(id);
    },
    select,
    createFolio: unfiltered(createFolio),
    createTable: unfiltered(createTable),
    createCalendar: unfiltered(createCalendar),
    importTextFiles: unfiltered(importTextFiles),
    uploadFiles: unfiltered(uploadFiles),
    createDirectory: unfiltered(createDirectory),
    remove,
    duplicate,
    togglePin,
    beginEncrypt,
    cancelEncrypt,
    confirmEncrypt,
    refresh: () => void refreshAction.run(),
  };

  const commands = useMemo<FolioTreeCommands>(
    () => ({
      ...state.commands,
      toggle: (id) => implRef.current.toggle(id),
      select: (node, options) => implRef.current.select(node, options),
      createFolio: (parentId, title) =>
        implRef.current.createFolio(parentId, title),
      createTable: (parentId) => implRef.current.createTable(parentId),
      createCalendar: (parentId) => implRef.current.createCalendar(parentId),
      importTextFiles: (files, parentId) =>
        implRef.current.importTextFiles(files, parentId),
      uploadFiles: (files, parentId) =>
        implRef.current.uploadFiles(files, parentId),
      createDirectory: (parentId, name) =>
        implRef.current.createDirectory(parentId, name),
      remove: (node) => implRef.current.remove(node),
      duplicate: (node) => implRef.current.duplicate(node),
      togglePin: (node) => implRef.current.togglePin(node),
      beginEncrypt: (node) => implRef.current.beginEncrypt(node),
      cancelEncrypt: () => implRef.current.cancelEncrypt(),
      confirmEncrypt: (passphrase) =>
        implRef.current.confirmEncrypt(passphrase),
      refresh: () => implRef.current.refresh(),
    }),
    [state.commands],
  );

  return {
    rows,
    filter,
    setFilter,
    loading: fetching,
    collapsed: shownCollapsed,
    selectedId: input.currentFolioId ?? revealedDirectoryId,
    selectedIds: range.ids.size > 0 ? range.ids : undefined,
    renamingId,
    dragId,
    drop,
    encryptingTitle,
    refreshing: refreshAction.loading,
    commands,
    canWrite: folioApi.create.can(),
  };
};
