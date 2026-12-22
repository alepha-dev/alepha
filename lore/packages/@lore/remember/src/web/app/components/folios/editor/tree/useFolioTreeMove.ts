import { useToast } from "@alepha/ui";
import { nodeHolds, resolveDrop, type TreeDropPosition } from "@alepha/ui/tree";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { DirectoryController } from "../../../../../../api/controllers/DirectoryController.ts";
import type { FolioController } from "../../../../../../api/controllers/FolioController.ts";
import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import { findFolioNode, type FolioTreeNode } from "./folioTreeNodes.ts";

export interface FolioTreeDirectoryItem {
  id: string;
  shortId: number;
  name: string;
  parentId?: string;
}

export interface UseFolioTreeMoveInput {
  projectId: number;
  tree: FolioTreeNode[];
  nodeById: Map<string, FolioTreeNode>;
  folios: FolioTreeEntry[];
  setFolios: (folios: FolioTreeEntry[]) => void;
  directories: FolioTreeDirectoryItem[];
  setDirectories: (directories: FolioTreeDirectoryItem[]) => void;
  range: { anchorId?: string; ids: ReadonlySet<string> };
  clearRange: () => void;
}

/**
 * Owns inline rename and single/range drag-drop moves for `useFolioTreeModel`
 * (#Q5479).
 */
export const useFolioTreeMove = (input: UseFolioTreeMoveInput) => {
  const { tr } = useI18n();
  const toast = useToast();
  const folioApi = useClient<FolioController>();
  const directoryApi = useClient<DirectoryController>();

  const {
    projectId,
    tree,
    nodeById,
    folios,
    setFolios,
    directories,
    setDirectories,
    range,
    clearRange,
  } = input;

  const renameAction = useAction<[string, string], void>(
    {
      handler: async (_ctx, id: string, name: string) => {
        const node = nodeById.get(id);
        if (!node) return;
        const trimmed = name.trim();
        if (!trimmed || trimmed === node.name) return;
        if (node.data.kind === "directory") {
          const updated = await directoryApi.renameDirectory({
            params: { id },
            body: { name: trimmed },
          });
          setDirectories(
            directories.map((d) =>
              d.id === id ? { ...d, name: updated.name } : d,
            ),
          );
        } else {
          const updated = await folioApi.update({
            params: { id },
            body: { title: trimmed },
          });
          setFolios(
            folios.map((f) => (f.id === id ? { ...f, ...updated } : f)),
          );
        }
      },
      invalidates: [
        ["folioTree", projectId],
        ["folio", projectId],
      ],
    },
    [
      nodeById,
      directories,
      setDirectories,
      folios,
      setFolios,
      directoryApi,
      folioApi,
      projectId,
    ],
  );

  const moveFolioAction = useAction<[string, string | undefined], void>(
    {
      handler: async (_ctx, id: string, parentId: string | undefined) => {
        const updated = await folioApi.update({
          params: { id },
          body: { directoryId: parentId ?? null },
        });
        setFolios(folios.map((f) => (f.id === id ? { ...f, ...updated } : f)));
      },
      invalidates: [
        ["folioTree", projectId],
        ["folio", projectId],
      ],
    },
    [folios, setFolios, folioApi, projectId],
  );

  const moveDirectoryAction = useAction<[string, string | undefined], void>(
    {
      handler: async (_ctx, id: string, parentId: string | undefined) => {
        const updated = await directoryApi.moveDirectory({
          params: { id },
          body: { parentId },
        });
        setDirectories(
          directories.map((d) =>
            d.id === id
              ? { ...d, parentId: updated.parentId, name: updated.name }
              : d,
          ),
        );
      },
      invalidates: [
        ["folioTree", projectId],
        ["folio", projectId],
      ],
    },
    [directories, setDirectories, directoryApi, projectId],
  );

  const moveGroupAction = useAction<
    [items: FolioTreeNode[], parentId: string | undefined],
    void
  >(
    {
      handler: async (_ctx, items, parentId) => {
        const progress = toast.show(
          tr("folios.editor.tree.move-group-pending", {
            args: [String(items.length)],
          }),
          "info",
          { duration: 60_000 },
        );
        try {
          const moved = await folioApi.moveFolioItems({
            body: {
              projectId,
              folioIds: items
                .filter((item) => item.data.kind !== "directory")
                .map((item) => item.id),
              directoryIds: items
                .filter((item) => item.data.kind === "directory")
                .map((item) => item.id),
              parentId: parentId ?? null,
            },
          });
          setFolios(
            folios.map((f) => {
              const next = moved.folios.find((it) => it.id === f.id);
              return next
                ? { ...f, title: next.title, directoryId: next.directoryId }
                : f;
            }),
          );
          setDirectories(
            directories.map((d) => {
              const next = moved.directories.find((it) => it.id === d.id);
              return next
                ? { ...d, parentId: next.parentId, name: next.name }
                : d;
            }),
          );
          clearRange();
          toast.success(
            tr("folios.editor.tree.move-group-done", {
              args: [String(moved.folios.length + moved.directories.length)],
            }),
            { id: progress },
          );
        } catch (error) {
          toast.dismiss(progress);
          throw error;
        }
      },
      invalidates: [
        ["folioTree", projectId],
        ["folio", projectId],
      ],
    },
    [
      folios,
      directories,
      setFolios,
      setDirectories,
      folioApi,
      directoryApi,
      projectId,
      range.anchorId,
    ],
  );

  const moveGroup = (targetId: string, position: TreeDropPosition): void => {
    if (moveGroupAction.loading) return;
    const target = findFolioNode(tree, targetId);
    if (!target) return;
    if (position === "inside" && target.data.kind !== "directory") return;
    const parentId = position === "inside" ? target.id : target.parentId;

    const selected = [...range.ids]
      .map((id) => findFolioNode(tree, id))
      .filter((node): node is FolioTreeNode => node !== undefined);
    if (
      parentId !== undefined &&
      selected.some(
        (node) => node.data.kind === "directory" && nodeHolds(node, parentId),
      )
    ) {
      toast.error(tr("folios.editor.tree.move-group-refused"));
      return;
    }
    const items = selected.filter(
      (node) =>
        !selected.some(
          (other) =>
            other.id !== node.id &&
            other.data.kind === "directory" &&
            nodeHolds(other, node.id),
        ) && (node.declaredParentId ?? node.parentId) !== parentId,
    );
    if (items.length === 0) return;
    void moveGroupAction.run(items, parentId);
  };

  const handleRename = async (id: string, name: string): Promise<void> => {
    await renameAction.run(id, name);
  };

  const handleMove = (
    currentDragId: string,
    targetId: string,
    position: TreeDropPosition,
  ): void => {
    if (range.ids.size > 1 && range.ids.has(currentDragId)) {
      moveGroup(targetId, position);
      return;
    }
    const target = resolveDrop(tree, currentDragId, targetId, position);
    if (!target) return;

    const dragged = findFolioNode(tree, currentDragId);
    if (!dragged) return;

    if (dragged.data.kind === "directory") {
      void moveDirectoryAction.run(currentDragId, target.parentId);
    } else {
      void moveFolioAction.run(currentDragId, target.parentId);
    }
  };

  return { handleRename, handleMove };
};
