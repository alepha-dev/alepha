import type { ImageUploadResult } from "@alepha/ui/markdown-editor";
import { type ElementRef, formatReference } from "@lore/core/web";
import { useAlepha, useClient } from "alepha/react";
import { useCallback } from "react";

import type { FolioController } from "../../../../api/controllers/FolioController.ts";
import { userFoliosAtom } from "../../atoms/userFoliosAtom.ts";
import { useFolioUpload } from "./useFolioUpload.ts";

/**
 * Where an image pasted or dropped in a text goes: a folio of its own, beside
 * the text, embedded as `![[#F12]]` (#Q5962). Registered by `KnowledgeShell`
 * on core's `ElementReferenceRegistry` (#E75, #Q2624).
 *
 * Nothing for a folio still being created, which sits nowhere yet, nor for a
 * protected one: its bytes would be stored in plain beside its ciphertext.
 */
export const useFolioElementImageUpload = (
  element: ElementRef,
  enabled: boolean,
): ((file: File) => Promise<ImageUploadResult>) | undefined => {
  const alepha = useAlepha();
  const folioApi = useClient<FolioController>();
  const uploadFile = useFolioUpload();
  const { projectId, id } = element;

  const handler = useCallback(
    async (file: File) => {
      // Read when the image lands, not when the text opened: the text may
      // have moved since.
      const directoryId = alepha.store
        .get(userFoliosAtom)
        ?.find((folio) => folio.id === id)?.directoryId;
      const created = await uploadFile({ file, projectId, directoryId });
      // In the list before the embed is in the text, so it shows at once.
      alepha.store.set(userFoliosAtom, [
        created,
        ...(alepha.store.get(userFoliosAtom) ?? []),
      ]);
      return {
        markdown: `![[${formatReference("folio", created.shortId)}]]`,
      };
    },
    [alepha, uploadFile, projectId, id],
  );

  return enabled && id !== undefined && folioApi.create.can()
    ? handler
    : undefined;
};
