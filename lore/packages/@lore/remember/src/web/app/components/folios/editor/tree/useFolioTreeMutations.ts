import { useDialog, useToast } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";

import type { DirectoryController } from "../../../../../../api/controllers/DirectoryController.ts";
import type { FolioController } from "../../../../../../api/controllers/FolioController.ts";
import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import { useFolioUpload } from "../../useFolioUpload.ts";
import { folioTitleFromFileName } from "./folioDropFiles.ts";
import type { FolioTreeNode } from "./folioTreeNodes.ts";
import type { FolioTreeDirectoryItem } from "./useFolioTreeMove.ts";

export interface UseFolioTreeMutationsInput {
  projectId: number;
  projectSlug: string;
  currentFolioId?: string;
  folios: FolioTreeEntry[];
  setFolios: (folios: FolioTreeEntry[]) => void;
  directories: FolioTreeDirectoryItem[];
  setDirectories: (directories: FolioTreeDirectoryItem[]) => void;
  expandOne: (id?: string) => void;
  beginRename: (id: string) => void;
}

/**
 * Owns create, delete, duplicate, and pin mutations for `useFolioTreeModel`
 * (#Q5479).
 */
export const useFolioTreeMutations = (input: UseFolioTreeMutationsInput) => {
  const { tr } = useI18n();
  const router = useRouter();
  const dialog = useDialog();
  const toast = useToast();
  const uploadFile = useFolioUpload();
  const folioApi = useClient<FolioController>();
  const directoryApi = useClient<DirectoryController>();

  const {
    projectId,
    projectSlug,
    currentFolioId,
    folios,
    setFolios,
    directories,
    setDirectories,
    expandOne,
    beginRename,
  } = input;

  const createFolioAction = useAction<
    [string | undefined, ("text" | "table" | "calendar")?, string?],
    void
  >(
    {
      handler: async (
        _ctx,
        parentId?: string,
        type = "text",
        title?: string,
      ) => {
        const created = await folioApi.create({
          body: {
            projectId,
            title:
              title ??
              (type === "table"
                ? tr("folios.editor.tree.untitled-table")
                : type === "calendar"
                  ? tr("folios.editor.tree.untitled-calendar")
                  : tr("folios.editor.tree.untitled-folio")),
            directoryId: parentId,
            ...(type !== "text" ? { type } : {}),
          },
        });
        setFolios([created, ...folios]);
        expandOne(parentId);
        // Named already: the tree does not ask for a name again.
        if (title === undefined) beginRename(created.id);
        await router.push(
          router.path("projectFoliosFolio", {
            params: {
              projectSlug,
              shortId: created.shortId,
            },
          }),
        );
      },
      invalidates: [["folioTree", projectId]],
    },
    [folios, setFolios, folioApi, projectId, projectSlug, router, tr],
  );

  const createFolio = async (
    parentId?: string,
    title?: string,
  ): Promise<void> => {
    await createFolioAction.run(parentId, "text", title);
  };

  const createTable = async (parentId?: string): Promise<void> => {
    await createFolioAction.run(parentId, "table");
  };

  const createCalendar = async (parentId?: string): Promise<void> => {
    await createFolioAction.run(parentId, "calendar");
  };

  const importTextFilesAction = useAction<[File[], string | undefined], void>(
    {
      handler: async (_ctx, files: File[], parentId?: string) => {
        const createdList: FolioTreeEntry[] = [];
        try {
          for (const file of files) {
            const content = await file.text();
            const title = folioTitleFromFileName(
              file.name,
              tr("folios.editor.tree.untitled-folio"),
            );
            const created = await folioApi.create({
              body: {
                projectId,
                title,
                content,
                directoryId: parentId,
              },
            });
            createdList.push(created);
          }
        } finally {
          if (createdList.length > 0) {
            setFolios([...createdList.toReversed(), ...folios]);
            expandOne(parentId);
          }
        }
        const lastCreated = createdList[createdList.length - 1];
        if (!lastCreated) return;
        await router.push(
          router.path("projectFoliosFolio", {
            params: {
              projectSlug,
              shortId: lastCreated.shortId,
            },
          }),
        );
      },
      invalidates: [["folioTree", projectId]],
    },
    [
      folios,
      setFolios,
      folioApi,
      projectId,
      projectSlug,
      router,
      tr,
      expandOne,
    ],
  );

  const importTextFiles = async (
    files: File[],
    parentId?: string,
  ): Promise<void> => {
    await importTextFilesAction.run(files, parentId);
  };

  /**
   * One after another, each its own folio: what was placed before a refusal
   * stays placed.
   */
  const uploadFilesAction = useAction<[File[], string | undefined], void>(
    {
      handler: async (_ctx, files: File[], directoryId?: string) => {
        const placed: FolioTreeEntry[] = [];
        const progress = toast.show(
          files.length === 1
            ? tr("folios.upload.pending", { args: [files[0].name] })
            : tr("folios.upload.pending-many", {
                args: [String(files.length)],
              }),
          "info",
          { duration: 60_000 },
        );
        try {
          for (const file of files) {
            placed.push(await uploadFile({ file, projectId, directoryId }));
          }
        } finally {
          toast.dismiss(progress);
          if (placed.length > 0) {
            setFolios([...placed.toReversed(), ...folios]);
            expandOne(directoryId);
          }
        }
        const last = placed.at(-1);
        if (!last) return;
        await router.push(
          router.path("projectFoliosFolio", {
            params: { projectSlug, shortId: last.shortId },
          }),
        );
      },
      invalidates: [["folioTree", projectId]],
      onError: async (error) => {
        await dialog.alert({
          title: tr("folios.upload.failed-title"),
          description: error.message,
        });
      },
    },
    [
      folios,
      setFolios,
      uploadFile,
      projectId,
      projectSlug,
      router,
      tr,
      expandOne,
      toast,
      dialog,
    ],
  );

  const uploadFiles = async (
    files: File[],
    directoryId?: string,
  ): Promise<void> => {
    // A second batch while one is sent is dropped by `run()`: say so.
    if (uploadFilesAction.loading) {
      toast.show(tr("folios.upload.busy"), "warning");
      return;
    }
    await uploadFilesAction.run(files, directoryId);
  };

  const createDirectoryAction = useAction<[string | undefined, string?], void>(
    {
      handler: async (_ctx, parentId?: string, name?: string) => {
        const created = await directoryApi.createDirectory({
          params: { projectId },
          body: {
            name: name ?? tr("folios.editor.tree.untitled-directory"),
            parentId,
          },
        });
        setDirectories([...directories, created]);
        expandOne(parentId);
        if (name === undefined) beginRename(created.id);
      },
      invalidates: [["folioTree", projectId]],
    },
    [directories, setDirectories, directoryApi, projectId, tr],
  );

  const createDirectory = async (
    parentId?: string,
    name?: string,
  ): Promise<void> => {
    await createDirectoryAction.run(parentId, name);
  };

  const deleteFolioAction = useAction<[string], void>(
    {
      handler: async (_ctx, id: string) => {
        await folioApi.delete({ params: { id } });
        setFolios(folios.filter((f) => f.id !== id));
        if (currentFolioId === id) {
          await router.push(
            router.path("projectFolios", {
              params: { projectSlug },
            }),
          );
        }
      },
      invalidates: [
        ["folioTree", projectId],
        ["folio", projectId],
      ],
    },
    [
      folios,
      setFolios,
      folioApi,
      currentFolioId,
      projectId,
      projectSlug,
      router,
    ],
  );

  const deleteDirectoryAction = useAction<
    [string, Set<string>, Set<string>],
    void
  >(
    {
      handler: async (
        _ctx,
        id: string,
        removedDirIds: Set<string>,
        removedFolioIds: Set<string>,
      ) => {
        await directoryApi.deleteDirectory({
          params: { id },
          query: { cascade: true },
        });
        setDirectories(directories.filter((d) => !removedDirIds.has(d.id)));
        setFolios(folios.filter((f) => !removedFolioIds.has(f.id)));
        if (currentFolioId && removedFolioIds.has(currentFolioId)) {
          await router.push(
            router.path("projectFolios", {
              params: { projectSlug },
            }),
          );
        }
      },
      invalidates: [
        ["folioTree", projectId],
        ["folio", projectId],
      ],
    },
    [
      directories,
      setDirectories,
      folios,
      setFolios,
      directoryApi,
      currentFolioId,
      projectId,
      projectSlug,
      router,
    ],
  );

  const remove = async (node: FolioTreeNode): Promise<void> => {
    if (node.data.kind === "directory") {
      const confirmed = await dialog.confirm({
        title: tr("folios.editor.tree.confirm-delete-directory-title"),
        description: tr("folios.editor.tree.confirm-delete-directory-body"),
        destructive: true,
      });
      if (!confirmed) return;
      const removedDirIds = new Set<string>();
      const removedFolioIds = new Set<string>();
      const collect = (n: FolioTreeNode): void => {
        if (n.data.kind === "directory") removedDirIds.add(n.id);
        else removedFolioIds.add(n.id);
        for (const child of n.children ?? []) collect(child);
      };
      collect(node);
      await deleteDirectoryAction.run(node.id, removedDirIds, removedFolioIds);
    } else {
      const confirmed = await dialog.confirm({
        title: tr("folios.confirm-delete-title"),
        description: tr("folios.confirm-delete-message"),
        destructive: true,
      });
      if (!confirmed) return;
      await deleteFolioAction.run(node.id);
    }
  };

  const duplicateAction = useAction<[FolioTreeNode], void>(
    {
      handler: async (_ctx, node: FolioTreeNode) => {
        if (node.data.kind === "directory") return;
        const source = await folioApi.get({ params: { id: node.id } });
        const created = await folioApi.create({
          body: {
            projectId,
            title: `${source.title}${tr("folio.action.duplicate-suffix")}`,
            content: source.content,
            summary: source.summary,
            protected: source.protected,
            directoryId: source.directoryId,
          },
        });
        setFolios([created, ...folios]);
        await router.push(
          router.path("projectFoliosFolio", {
            params: {
              projectSlug,
              shortId: created.shortId,
            },
          }),
        );
      },
      invalidates: [["folioTree", projectId]],
    },
    [folios, setFolios, folioApi, projectId, projectSlug, router, tr],
  );

  const duplicate = async (node: FolioTreeNode): Promise<void> => {
    await duplicateAction.run(node);
  };

  const pinAction = useAction<[FolioTreeNode], void>(
    {
      handler: async (_ctx, node: FolioTreeNode) => {
        if (node.data.kind === "directory") return;
        const updated = await folioApi.update({
          params: { id: node.id },
          body: { pinned: !node.data.pinned },
        });
        setFolios(
          folios.map((f) => (f.id === node.id ? { ...f, ...updated } : f)),
        );
      },
      invalidates: [
        ["folioTree", projectId],
        ["folio", projectId],
      ],
    },
    [folios, setFolios, folioApi, projectId],
  );

  const togglePin = async (node: FolioTreeNode): Promise<void> => {
    await pinAction.run(node);
  };

  return {
    createFolio,
    createTable,
    createCalendar,
    importTextFiles,
    uploadFiles,
    createDirectory,
    remove,
    duplicate,
    togglePin,
  };
};
