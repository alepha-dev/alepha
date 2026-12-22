import { useDialog, useToast } from "@alepha/ui";
import { currentProjectAtom } from "@lore/core/web";
import { CryptoProvider } from "alepha/crypto";
import {
  QueryCache,
  useAction,
  useAlepha,
  useClient,
  useInject,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { useEffect, useState } from "react";

import type { FolioController } from "../../../../../api/controllers/FolioController.ts";
import type { FolioResource as Folio } from "../../../../../api/schemas/folioResourceSchema.ts";
import { isRowsFolio } from "../../../../../api/schemas/folioTypeSchema.ts";
import { userFoliosAtom } from "../../../atoms/userFoliosAtom.ts";
import {
  ensureProtectedKeysAutoLock,
  getProtectedKey,
  rememberProtectedKey,
} from "../protectedFolioKeys.ts";
import type {
  FolioActionId,
  FolioActionState,
} from "./header/folioMenuModel.ts";
import { type FolioDraft, sameValues } from "./useFolioDraft.ts";
import { useFolioExport } from "./useFolioExport.ts";
import { useFolioProtection } from "./useFolioProtection.ts";

export type FolioActionHandlers = Record<
  FolioActionId,
  () => void | Promise<void>
>;

export interface UseFolioActionsInput {
  folio?: Folio;
  directoryId?: string;
  draft: FolioDraft;
  createDirectory: () => void;
  panes: {
    tree: boolean;
    inspector: boolean;
    toggleTree: () => void;
    toggleInspector: () => void;
    toggleFocus: () => void;
    openHistory: () => void;
  };
  find: { show: () => void };
  mode: {
    editing: boolean;
    toggle: () => void;
  };
  /**
   * Shown on a phone: see {@link FolioActionState.phone}.
   */
  phone?: boolean;
  format: { run: (id: FolioActionId) => void };
  table?: {
    current: {
      insertRow: () => void;
      insertColumn: () => void;
      find: () => void;
      importRows: () => void;
    } | null;
  };
}

export interface UseFolioActionsResult {
  handlers: FolioActionHandlers;
  locked: boolean;
  unlock: (passphrase: string) => Promise<string | null>;
  saving: boolean;
  actionState: FolioActionState;
  directoryId?: string;
  moveDialogOpen: boolean;
  addToDashboardOpen: boolean;
  closeAddToDashboard: () => void;
  recentlyDeletedOpen: boolean;
  closeRecentlyDeleted: () => void;
  summaryOpen: boolean;
  closeSummary: () => void;
  closeMoveDialog: () => void;
  confirmMove: (directoryId: string | null) => Promise<void>;
  encryptDialogOpen: boolean;
  closeEncryptDialog: () => void;
  confirmEncrypt: (passphrase: string) => Promise<string | null>;
  applyReverted: (folio: Folio, syncCache?: boolean) => Promise<void>;
}

/**
 * Owns every mutation the folio workspace can perform: save, pin,
 * duplicate, export, encrypt (and remove protection), delete, move — plus
 * dispatching pane-toggle and find-in-folio actions (#Q5479).
 */
export const useFolioActions = (
  input: UseFolioActionsInput,
): UseFolioActionsResult => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const router = useRouter();
  const dialog = useDialog();
  const toaster = useToast();
  const cryptoProvider = useInject(CryptoProvider);
  const folioApi = useClient<FolioController>();
  const [project] = useStore(currentProjectAtom);
  const [folios, setFolios] = useStore(userFoliosAtom);
  const projectSlug = project ? project.slug : "";

  const syncFolioCache = (updated: Folio, preserveMetadata = true): void => {
    const cache = alepha.inject(QueryCache);
    const key = ["folio", updated.projectId, updated.shortId];
    const existing = cache.get(key)?.data as Folio | undefined;
    cache.set(key, {
      ...existing,
      ...updated,
      metadata: updated.metadata
        ? updated.metadata
        : preserveMetadata
          ? existing?.metadata
          : undefined,
    });
  };

  const openRow = input.folio
    ? folios.find((f) => f.id === input.folio?.id)
    : undefined;
  const savedAt = input.draft.savedAt;
  const adoptTitle = input.draft.adoptTitle;
  const liveTitle = input.draft.getLiveValues().title;

  useEffect(() => {
    if (!openRow || !savedAt) return;
    if (openRow.updatedAt <= savedAt) return;
    if (openRow.title === liveTitle) return;
    adoptTitle(openRow.title, openRow.updatedAt);
  }, [openRow?.updatedAt, openRow?.title, savedAt, adoptTitle]);

  const [isPinned, setIsPinned] = useState<boolean>(!!input.folio?.pinned);
  const [addingToDashboard, setAddingToDashboard] = useState(false);
  const [recentlyDeletedOpen, setRecentlyDeletedOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [currentDirectoryId, setCurrentDirectoryId] = useState<
    string | undefined
  >(input.folio?.directoryId);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);

  const protection = useFolioProtection({
    folio: input.folio,
    projectId: project?.id,
    draft: input.draft,
    folios,
    setFolios,
    syncFolioCache,
  });

  const {
    isProtected,
    locked,
    protectedSalt,
    setCurrentContent,
    encryptDialogOpen,
    setEncryptDialogOpen,
    unlock,
    confirmEncrypt,
    removeProtection,
  } = protection;

  const applyReverted = async (
    folio: Folio,
    syncCache?: boolean,
  ): Promise<void> => {
    setIsPinned(!!folio.pinned);
    setCurrentDirectoryId(folio.directoryId);
    await protection.applyReverted(folio, syncCache);
  };

  const { exportFolio } = useFolioExport({
    folio: input.folio,
    draft: input.draft,
    isProtected,
    locked,
  });

  const save = async (): Promise<void> => {
    const folio = input.folio;
    if (!folio && !project) {
      return;
    }
    const values = input.draft.getLiveValues();

    let contentToSend = values.content;
    if (isProtected) {
      if (locked || !folio) {
        toaster.error(tr("folios.protected.unlock-before-edit"));
        return;
      }
      const cachedKey = getProtectedKey(folio.id);
      if (!cachedKey) {
        toaster.error(tr("folios.protected.unlock-before-edit"));
        return;
      }
      if (!protectedSalt) {
        toaster.error(tr("folios.protected.invalid-envelope"));
        return;
      }
      contentToSend = await cryptoProvider.encryptWithPassphrase(
        values.content,
        cachedKey,
        protectedSalt,
      );
      rememberProtectedKey(folio.id, cachedKey);
    }

    const title = values.title.trim() || tr("folios.title-placeholder");

    const saved = folio
      ? await folioApi.update({
          params: { id: folio.id },
          body: {
            title,
            summary: values.summary,
            content: contentToSend,
            protected: isProtected,
          },
        })
      : await folioApi.create({
          body: {
            title,
            summary: values.summary,
            content: contentToSend,
            protected: false,
            projectId: project!.id,
            directoryId: input.directoryId,
          },
        });
    setCurrentContent(contentToSend);
    let nextFolios = folio
      ? folios.map((f) => (f.id === saved.id ? { ...f, ...saved } : f))
      : [saved as Folio, ...folios];
    setFolios(nextFolios);
    input.draft.markSaved(saved.updatedAt, values, saved.revisionsChanged);
    if (folio) {
      syncFolioCache(saved as Folio, false);
    }

    if (!folio) {
      const latest = input.draft.getLiveValues();
      if (!sameValues(latest, values)) {
        const latestTitle =
          latest.title.trim() || tr("folios.title-placeholder");
        const caughtUp = await folioApi.update({
          params: { id: saved.id },
          body: {
            title: latestTitle,
            summary: latest.summary,
            content: latest.content,
          },
        });
        nextFolios = nextFolios.map((f) =>
          f.id === caughtUp.id ? (caughtUp as Folio) : f,
        );
        setFolios(nextFolios);
        input.draft.markSaved(caughtUp.updatedAt, latest);
      }
      await router.push(
        router.path("projectFoliosFolio", {
          params: { projectSlug, shortId: saved.shortId },
        }),
      );
    }
  };

  const saveAction = useAction(
    {
      handler: save,
      invalidates: [["folioTree", project?.id]],
      onError: (error) => {
        if ((error as { status?: number }).status === 409) return;
        toaster.error(error.message);
      },
    },
    [
      isProtected,
      locked,
      protectedSalt,
      input.folio,
      input.directoryId,
      input.draft,
      project,
      folioApi,
      folios,
      setFolios,
      alepha,
      router,
      projectSlug,
      tr,
      toaster,
      cryptoProvider,
    ],
  );

  // What a member presses Save for once every edit saves itself: a version
  // the history's cap never drops.
  const keepAction = useAction(
    {
      handler: async () => {
        const folio = input.folio;
        if (!folio) return;
        if (input.draft.isDirtyNow()) await saveAction.run();
        // The save failed, and said so: there is nothing new to keep.
        if (input.draft.isDirtyNow()) return;
        await folioApi.keepVersion({ params: { id: folio.id } });
        toaster.success(tr("folios.keep.done"));
      },
      invalidates: [["folio-history", input.folio?.id]],
    },
    [input.folio, input.draft, saveAction.run, folioApi, toaster, tr],
  );

  const duplicateAction = useAction(
    {
      handler: async () => {
        const folio = input.folio;
        if (!folio || !project) return;
        if (isProtected && locked) {
          toaster.error(tr("folios.protected.unlock-before-edit"));
          return;
        }
        const values = input.draft.getLiveValues();
        let contentToSend = values.content;
        let keyForDuplicate: CryptoKey | undefined;
        if (isProtected) {
          keyForDuplicate = getProtectedKey(folio.id);
          if (!keyForDuplicate) {
            toaster.error(tr("folios.protected.unlock-before-edit"));
            return;
          }
          if (!protectedSalt) {
            toaster.error(tr("folios.protected.invalid-envelope"));
            return;
          }
          contentToSend = await cryptoProvider.encryptWithPassphrase(
            values.content,
            keyForDuplicate,
            protectedSalt,
          );
        }
        const created = await folioApi.create({
          body: {
            title: `${values.title.trim() || tr("folios.title-placeholder")}${tr("folio.action.duplicate-suffix")}`,
            summary: values.summary,
            ...(isRowsFolio(folio.type)
              ? { type: folio.type, copyTableFrom: folio.id }
              : { content: contentToSend, protected: isProtected }),
            projectId: project.id,
            directoryId: currentDirectoryId,
          },
        });
        if (isProtected && keyForDuplicate) {
          rememberProtectedKey(created.id, keyForDuplicate);
          ensureProtectedKeysAutoLock();
        }
        setFolios([created as Folio, ...folios]);
        await router.push(
          router.path("projectFoliosFolio", {
            params: { projectSlug, shortId: created.shortId },
          }),
        );
      },
      invalidates: [["folioTree", project?.id]],
    },
    [
      input.folio,
      input.draft,
      project,
      isProtected,
      locked,
      protectedSalt,
      currentDirectoryId,
      folioApi,
      folios,
      setFolios,
      alepha,
      router,
      projectSlug,
      tr,
      toaster,
      cryptoProvider,
    ],
  );

  const pinAction = useAction(
    {
      handler: async () => {
        const folio = input.folio;
        if (!folio) return;
        const next = !isPinned;
        const updated = await folioApi.update({
          params: { id: folio.id },
          body: { pinned: next },
        });
        setIsPinned(next);
        syncFolioCache(updated as Folio);
        setFolios(
          folios.map((f) => (f.id === updated.id ? { ...f, ...updated } : f)),
        );
      },
      invalidates: [["folioTree", project?.id]],
    },
    [input.folio, isPinned, folioApi, folios, setFolios, alepha, projectSlug],
  );

  const deleteAction = useAction(
    {
      handler: async () => {
        const folio = input.folio;
        if (!folio) return;
        await folioApi.delete({ params: { id: folio.id } });
        input.draft.markSaved(folio.updatedAt, input.draft.getLiveValues());
        setFolios(folios.filter((f) => f.id !== folio.id));
        await router.push(
          router.path("projectFolios", { params: { projectSlug } }),
        );
      },
      invalidates: [
        ["folioTree", project?.id],
        ["folio", project?.id],
      ],
    },
    [input.folio, folios, setFolios, alepha, router, projectSlug, folioApi],
  );

  const handleDelete = async (): Promise<void> => {
    const confirmed = await dialog.confirm({
      title: tr("folios.confirm-delete-title"),
      description: tr("folios.confirm-delete-message"),
      destructive: true,
    });
    if (confirmed) await deleteAction.run();
  };

  const confirmMoveAction = useAction<[string | null], void>(
    {
      handler: async (_ctx, directoryId) => {
        const folio = input.folio;
        if (!folio) return;
        const updated = await folioApi.update({
          params: { id: folio.id },
          body: { directoryId },
        });
        setFolios(
          folios.map((f) => (f.id === updated.id ? { ...f, ...updated } : f)),
        );
        setCurrentDirectoryId(directoryId ?? undefined);
        setMoveDialogOpen(false);
      },
      invalidates: [
        ["folioTree", project?.id],
        ["folio", project?.id],
      ],
    },
    [input.folio, folioApi, folios, setFolios, alepha, projectSlug],
  );

  const confirmMove = async (directoryId: string | null): Promise<void> => {
    await confirmMoveAction.run(directoryId);
  };

  const handlers: FolioActionHandlers = {
    "folio.new": () => {
      if (!project) return;
      void router.push(
        router.path("projectFoliosNew", { params: { projectSlug } }),
      );
    },
    "folio.newDirectory": () => input.createDirectory(),
    "folio.save": () => {
      void saveAction.run();
    },
    // On the create page there is no version yet: it creates the folio.
    "folio.keep": () => {
      void (input.folio ? keepAction.run() : saveAction.run());
    },
    "folio.duplicate": () => {
      void duplicateAction.run();
    },
    "folio.move": () => {
      if (!input.folio) return;
      setMoveDialogOpen(true);
    },
    "folio.pin": () => {
      void pinAction.run();
    },
    "folio.export": exportFolio,
    "folio.encrypt": () => {
      if (!isProtected) {
        setEncryptDialogOpen(true);
        return;
      }
      if (locked) {
        toaster.error(tr("folios.protected.unlock-before-edit"));
        return;
      }
      removeProtection();
    },
    "folio.delete": () => {
      void handleDelete();
    },
    "edit.bold": () => input.format.run("edit.bold"),
    "edit.italic": () => input.format.run("edit.italic"),
    "edit.code": () => input.format.run("edit.code"),
    "edit.spoiler": () => input.format.run("edit.spoiler"),
    "insert.heading1": () => input.format.run("insert.heading1"),
    "insert.heading2": () => input.format.run("insert.heading2"),
    "insert.heading3": () => input.format.run("insert.heading3"),
    "insert.bulletList": () => input.format.run("insert.bulletList"),
    "insert.numberedList": () => input.format.run("insert.numberedList"),
    "insert.quote": () => input.format.run("insert.quote"),
    "insert.table": () => input.format.run("insert.table"),
    "insert.codeBlock": () => input.format.run("insert.codeBlock"),
    "insert.diagram": () => input.format.run("insert.diagram"),
    "insert.divider": () => input.format.run("insert.divider"),
    "insert.row": () => input.table?.current?.insertRow(),
    "folio.importRows": () => input.table?.current?.importRows(),
    "folio.addToDashboard": () => setAddingToDashboard(true),
    "folio.recentlyDeleted": () => setRecentlyDeletedOpen(true),
    "folio.editSummary": () => setSummaryOpen(true),
    "insert.column": () => input.table?.current?.insertColumn(),
    "edit.find": () =>
      input.table?.current ? input.table.current.find() : input.find.show(),
    "view.mode": () => input.mode.toggle(),
    "view.tree": () => input.panes.toggleTree(),
    "view.inspector": () => input.panes.toggleInspector(),
    "view.focus": () => input.panes.toggleFocus(),
    "history.revisions": () => input.panes.openHistory(),
  };

  const actionState: FolioActionState = {
    locked,
    isNew: !input.folio,
    isTable: isRowsFolio(input.folio?.type),
    isFile: input.folio?.type === "file",
    dirty: input.draft.dirty,
    isProtected,
    isPinned,
    editing: input.mode.editing,
    phone: input.phone,
    readOnly: !folioApi.update.can(),
  };

  return {
    handlers,
    locked,
    unlock,
    saving: saveAction.loading,
    actionState,
    directoryId: currentDirectoryId,
    moveDialogOpen,
    closeMoveDialog: () => setMoveDialogOpen(false),
    addToDashboardOpen: addingToDashboard,
    closeAddToDashboard: () => setAddingToDashboard(false),
    recentlyDeletedOpen,
    closeRecentlyDeleted: () => setRecentlyDeletedOpen(false),
    summaryOpen,
    closeSummary: () => setSummaryOpen(false),
    confirmMove,
    encryptDialogOpen,
    closeEncryptDialog: () => setEncryptDialogOpen(false),
    confirmEncrypt,
    applyReverted,
  };
};
