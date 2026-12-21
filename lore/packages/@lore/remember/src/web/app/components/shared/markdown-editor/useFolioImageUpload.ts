import { resizeImage } from "@alepha/ui/form";
import { AlephaError } from "alepha";
import {
  FileSources,
  QueryCache,
  useAlepha,
  useClient,
  useInject,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useCallback } from "react";

import type { FolioAttachmentController } from "../../../../../api/controllers/FolioAttachmentController.ts";
import { folioAssetPath } from "../../../../../schemas/folioAssetReference.ts";
import { FOLIO_IMAGE_MAX_WIDTH } from "../../folios/folioImageBounds.ts";
import { uploadFolioFile } from "../../folios/uploadFolioFile.ts";

/**
 * Image upload handler for folio markdown: two-step attachment upload —
 * framework file bytes, then registration as an attachment of `folioId`.
 *
 * Returns the **relative** `assets/<name>` path, not `/api/files/<uuid>`.
 * That is what makes an export a copy rather than a transform: the stored
 * markdown is the exported markdown, and an unzipped folio opens correctly
 * in any markdown viewer sitting next to its `assets/` folder. The reader
 * (`rewriteWikiLinks`) and the editor's `imagePreviewHandler` are what
 * turn it back into a URL for display.
 *
 * The name comes from the server's response, not from `file.name` — the
 * two differ whenever the folio already had an attachment by that name and
 * `FolioAttachmentService` auto-suffixed it. Using the local name would write a
 * reference that resolves to nothing.
 *
 * Returns `undefined` when disabled — protected folios must not upload
 * plaintext bytes next to encrypted content, and the editor hides its
 * image button when no handler is provided.
 *
 * A plain function, not a `useAction` run, on purpose (#E59): the markdown
 * editor awaits the path it returns and needs a failure to reject, which a
 * `run()` resolving `undefined` would not do.
 */
export const useFolioImageUpload = (
  projectId: number | undefined,
  folioId: string | undefined,
  enabled: boolean,
): ((file: File) => Promise<string>) | undefined => {
  const alepha = useAlepha();
  const { tr } = useI18n();
  const files = useInject(FileSources);
  const attachmentApi = useClient<FolioAttachmentController>();

  const handler = useCallback(
    async (original: File) => {
      if (projectId === undefined || folioId === undefined) {
        throw new AlephaError("No folio in scope for image upload");
      }
      // MDXEditor's paste handler calls this with `DataTransferItem
      // .getAsFile()`, which is typed `File | null`. It only ever reaches
      // here for items it has already confirmed are images, so a null is
      // not expected — but an unguarded one would surface as a confusing
      // `resizeImage` crash rather than a clear refusal.
      if (!original) {
        throw new AlephaError("Nothing to upload");
      }
      // Downscaled before the bytes leave the machine, exactly as the
      // Attachments panel does it. This path carries the toolbar's image
      // button AND paste — MDXEditor routes clipboard images straight
      // through here — so a screenshot pasted with ⌘V is the commonest
      // upload in the app and the one most worth shrinking: a Retina
      // capture is several megabytes of PNG rendered at document width.
      //
      // Best-effort by design: an SVG, a non-raster file, a browser
      // without `OffscreenCanvas`, or a re-encode that comes out larger
      // all return the input untouched.
      const file = await resizeImage(original, {
        maxWidth: FOLIO_IMAGE_MAX_WIDTH,
      });
      // Refused before sending when over the bucket's cap, and told in a
      // sentence, a 4xx the error inbox leaves out (#Q5125).
      const uploadedJson = await uploadFolioFile(
        file,
        {
          tooLarge: (name, size, limit) =>
            tr("folios.upload.tooLarge", { args: [name, size, limit] }),
          tooLargeForServer: (name, size) =>
            tr("folios.upload.tooLargeForServer", { args: [name, size] }),
          refused: (name, reason) =>
            tr("folios.upload.refused", { args: [name, reason] }),
          failed: (name, status) =>
            tr("folios.upload.failed", { args: [name, status] }),
        },
        original.name,
        files,
      );
      const attachment = await attachmentApi.registerAttachment({
        params: { projectId },
        body: {
          fileId: uploadedJson.id,
          name: file.name,
          folioId,
        },
      });
      alepha.inject(QueryCache).invalidate(["folio", projectId]);
      return folioAssetPath(attachment.name);
    },
    [alepha, attachmentApi, files, projectId, folioId, tr],
  );

  // A paste is a write: dropping an image into the editor uploads a file to
  // the project whether or not the draft is ever saved.
  return enabled &&
    projectId !== undefined &&
    folioId !== undefined &&
    attachmentApi.registerAttachment.can()
    ? handler
    : undefined;
};
