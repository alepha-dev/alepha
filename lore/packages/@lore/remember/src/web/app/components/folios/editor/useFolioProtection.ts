import { useDialog, useToast } from "@alepha/ui";
import { CryptoProvider } from "alepha/crypto";
import { useAction, useClient, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useRef, useState } from "react";

import type { FolioController } from "../../../../../api/controllers/FolioController.ts";
import type { FolioResource as Folio } from "../../../../../api/schemas/folioResourceSchema.ts";
import type { FolioTreeEntry } from "../../../../../api/schemas/folioTreeEntrySchema.ts";
import {
  ensureProtectedKeysAutoLock,
  forgetProtectedKey,
  getProtectedKey,
  onProtectedKeysChange,
  rememberProtectedKey,
} from "../protectedFolioKeys.ts";
import {
  decryptEnvelopeWithKey,
  parseProtectedEnvelope,
} from "./protectedEnvelope.ts";
import type { FolioDraft, FolioDraftValues } from "./useFolioDraft.ts";

export interface UseFolioProtectionInput {
  folio?: Folio;
  projectId?: number;
  draft: FolioDraft;
  folios: FolioTreeEntry[];
  setFolios: (folios: FolioTreeEntry[]) => void;
  syncFolioCache: (updated: Folio, preserveMetadata?: boolean) => void;
}

export interface UseFolioProtectionResult {
  isProtected: boolean;
  locked: boolean;
  protectedSalt?: string;
  setCurrentContent: (content: string) => void;
  encryptDialogOpen: boolean;
  setEncryptDialogOpen: (open: boolean) => void;
  unlock: (passphrase: string) => Promise<string | null>;
  confirmEncrypt: (passphrase: string) => Promise<string | null>;
  removeProtection: () => void;
  applyReverted: (folio: Folio, syncCache?: boolean) => Promise<void>;
}

/**
 * Owns passphrase-protection state, auto-unlock/auto-lock effects, unlock,
 * encrypt, remove-protection, and history-revert decryption for `useFolioActions`
 * (#Q5479).
 */
export const useFolioProtection = (
  input: UseFolioProtectionInput,
): UseFolioProtectionResult => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const toaster = useToast();
  const cryptoProvider = useInject(CryptoProvider);
  const folioApi = useClient<FolioController>();

  const { folio, projectId, draft, folios, setFolios, syncFolioCache } = input;

  const [isProtected, setIsProtected] = useState<boolean>(!!folio?.protected);
  const [unlocked, setUnlocked] = useState<boolean>(!folio?.protected);
  const [protectedSalt, setProtectedSalt] = useState<string | undefined>(() =>
    folio?.protected
      ? (parseProtectedEnvelope(folio.content)?.salt ?? undefined)
      : undefined,
  );
  const currentContent = useRef<string | undefined>(folio?.content);
  const [encryptDialogOpen, setEncryptDialogOpen] = useState(false);

  const locked = isProtected && !unlocked;

  const applyDecryptedContent = (target: Folio, plaintext: string): void => {
    draft.form.input.content.set(plaintext);
    const live = draft.getLiveValues();
    const baselineValues: FolioDraftValues = {
      title: live.title,
      summary: live.summary,
      content: plaintext,
    };
    draft.markSaved(target.updatedAt, baselineValues);
    setUnlocked(true);
  };

  const applyReverted = async (
    reverted: Folio,
    syncCache = true,
  ): Promise<void> => {
    const syncAtoms = (): void => {
      setFolios(folios.map((f) => (f.id === reverted.id ? reverted : f)));
      if (syncCache) {
        syncFolioCache(reverted);
      }
      currentContent.current = reverted.content;
    };
    const bumpSavedAt = (): void => {
      draft.touchSavedAt(reverted.updatedAt);
    };

    if (isProtected) {
      const cachedKey = locked ? undefined : getProtectedKey(reverted.id);
      if (!cachedKey) {
        bumpSavedAt();
        syncAtoms();
        return;
      }
      try {
        const plaintext = await decryptEnvelopeWithKey(
          cachedKey,
          reverted.content,
        );
        draft.form.input.title.set(reverted.title);
        draft.form.input.summary.set(reverted.summary);
        applyDecryptedContent(reverted, plaintext);
      } catch {
        toaster.error(tr("folios.protected.unlock-failed"));
        bumpSavedAt();
      }
      syncAtoms();
      return;
    }

    draft.form.input.title.set(reverted.title);
    draft.form.input.summary.set(reverted.summary);
    applyDecryptedContent(reverted, reverted.content);
    syncAtoms();
  };

  useEffect(() => {
    if (!folio?.protected) return;
    const cached = getProtectedKey(folio.id);
    if (!cached) return;
    let alive = true;
    void (async () => {
      try {
        const plaintext = await decryptEnvelopeWithKey(cached, folio.content);
        if (!alive) return;
        applyDecryptedContent(folio, plaintext);
      } catch {
        forgetProtectedKey(folio.id);
      }
    })();
    return () => {
      alive = false;
    };
  }, [folio?.id]);

  const folioId = folio?.id;
  useEffect(() => {
    if (!folioId || !isProtected) return;
    return onProtectedKeysChange(() => {
      setUnlocked(!!getProtectedKey(folioId));
    });
  }, [folioId, isProtected]);

  const unlock = async (passphrase: string): Promise<string | null> => {
    if (!folio) return null;
    const content = currentContent.current ?? folio.content;
    const envelope = parseProtectedEnvelope(content);
    if (!envelope) return tr("folios.protected.invalid-envelope");
    try {
      const key = await cryptoProvider.deriveKeyFromPassphrase(
        passphrase,
        envelope.salt,
        envelope.iterations,
      );
      const plaintext = await decryptEnvelopeWithKey(key, content);
      rememberProtectedKey(folio.id, key);
      ensureProtectedKeysAutoLock();
      if (draft.dirty) {
        setUnlocked(true);
      } else {
        applyDecryptedContent(folio, plaintext);
      }
      return null;
    } catch {
      return tr("folios.protected.unlock-failed");
    }
  };

  const removeProtectionAction = useAction(
    {
      handler: async () => {
        if (!folio || locked) return;
        const confirmed = await dialog.confirm({
          title: tr("folios.protected.remove-confirm-title"),
          description: tr("folios.protected.remove-confirm-body"),
          destructive: true,
        });
        if (!confirmed) return;
        const values = draft.getLiveValues();
        const updated = await folioApi.update({
          params: { id: folio.id },
          body: {
            title: values.title,
            summary: values.summary,
            content: values.content,
            protected: false,
          },
        });
        forgetProtectedKey(folio.id);
        setIsProtected(false);
        setUnlocked(true);
        currentContent.current = values.content;
        setProtectedSalt(undefined);
        setFolios(
          folios.map((f) => (f.id === updated.id ? (updated as Folio) : f)),
        );
        syncFolioCache(updated as Folio);
        draft.markSaved(updated.updatedAt, values);
      },
      invalidates: [["folioTree", projectId]],
    },
    [folio, draft, locked, dialog, tr, folioApi, folios, setFolios, projectId],
  );

  const confirmEncryptAction = useAction<[string], string | null>(
    {
      handler: async (_ctx, passphrase) => {
        if (!folio) return null;
        try {
          const saltHex = cryptoProvider.randomUUID().replace(/-/g, "");
          const key = await cryptoProvider.deriveKeyFromPassphrase(
            passphrase,
            saltHex,
          );
          const values = draft.getLiveValues();
          const envelope = await cryptoProvider.encryptWithPassphrase(
            values.content,
            key,
            saltHex,
          );
          const updated = await folioApi.update({
            params: { id: folio.id },
            body: {
              title: values.title,
              summary: values.summary,
              content: envelope,
              protected: true,
            },
          });
          rememberProtectedKey(updated.id, key);
          ensureProtectedKeysAutoLock();
          setIsProtected(true);
          setUnlocked(true);
          setProtectedSalt(saltHex);
          currentContent.current = envelope;
          setFolios(
            folios.map((f) => (f.id === updated.id ? (updated as Folio) : f)),
          );
          syncFolioCache(updated as Folio);
          draft.markSaved(updated.updatedAt, values);
          setEncryptDialogOpen(false);
          return null;
        } catch {
          return tr("folios.protected.encrypt-failed");
        }
      },
      invalidates: [["folioTree", projectId]],
    },
    [folio, draft, cryptoProvider, folioApi, folios, setFolios, projectId, tr],
  );

  const confirmEncrypt = (passphrase: string): Promise<string | null> =>
    confirmEncryptAction
      .run(passphrase)
      .then((result) => (result.ok ? result.value : null));

  return {
    isProtected,
    locked,
    protectedSalt,
    setCurrentContent: (content: string) => {
      currentContent.current = content;
    },
    encryptDialogOpen,
    setEncryptDialogOpen,
    unlock,
    confirmEncrypt,
    removeProtection: () => {
      void removeProtectionAction.run();
    },
    applyReverted,
  };
};
