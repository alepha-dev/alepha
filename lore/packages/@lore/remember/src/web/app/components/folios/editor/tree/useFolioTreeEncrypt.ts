import { CryptoProvider } from "alepha/crypto";
import { useAction, useClient, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { FolioController } from "../../../../../../api/controllers/FolioController.ts";
import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import {
  ensureProtectedKeysAutoLock,
  rememberProtectedKey,
} from "../../protectedFolioKeys.ts";
import type { FolioTreeNode } from "./folioTreeNodes.ts";

export interface UseFolioTreeEncryptInput {
  projectId: number;
  folios: FolioTreeEntry[];
  setFolios: (folios: FolioTreeEntry[]) => void;
}

/**
 * Owns encrypting an unprotected folio from the tree context menu (#Q5479).
 */
export const useFolioTreeEncrypt = (input: UseFolioTreeEncryptInput) => {
  const { tr } = useI18n();
  const folioApi = useClient<FolioController>();
  const cryptoProvider = useInject(CryptoProvider);

  const { projectId, folios, setFolios } = input;

  const [encrypting, setEncrypting] = useState<
    { id: string; title: string } | undefined
  >();

  const beginEncrypt = (node: FolioTreeNode): void => {
    if (node.data.kind !== "folio") return;
    setEncrypting({ id: node.id, title: node.name });
  };

  const cancelEncrypt = (): void => setEncrypting(undefined);

  const encryptAction = useAction<[string], string | null>(
    {
      handler: async (_ctx, passphrase: string) => {
        const target = encrypting;
        if (!target) return null;
        try {
          const source = await folioApi.get({ params: { id: target.id } });
          if (source.protected) {
            return tr("folios.protected.already-protected");
          }
          const saltHex = cryptoProvider.randomUUID().replace(/-/g, "");
          const key = await cryptoProvider.deriveKeyFromPassphrase(
            passphrase,
            saltHex,
          );
          const envelope = await cryptoProvider.encryptWithPassphrase(
            source.content,
            key,
            saltHex,
          );
          const updated = await folioApi.update({
            params: { id: target.id },
            body: { content: envelope, protected: true },
          });
          rememberProtectedKey(updated.id, key);
          ensureProtectedKeysAutoLock();
          setFolios(
            folios.map((f) => (f.id === updated.id ? { ...f, ...updated } : f)),
          );
          setEncrypting(undefined);
          return null;
        } catch {
          return tr("folios.protected.encrypt-failed");
        }
      },
      invalidates: [
        ["folioTree", projectId],
        ["folio", projectId],
      ],
    },
    [encrypting, folios, setFolios, folioApi, cryptoProvider, projectId, tr],
  );

  const confirmEncrypt = (passphrase: string): Promise<string | null> =>
    encryptAction
      .run(passphrase)
      .then((result) => (result.ok ? result.value : null));

  return {
    encryptingTitle: encrypting?.title,
    beginEncrypt,
    cancelEncrypt,
    confirmEncrypt,
  };
};
