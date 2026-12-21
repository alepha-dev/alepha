import { resizeImage } from "@alepha/ui/form";
import { FileSources, useClient, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { FolioController } from "../../../../api/controllers/FolioController.ts";
import type { FolioTreeEntry } from "../../../../api/schemas/folioTreeEntrySchema.ts";
import { FOLIO_IMAGE_MAX_WIDTH } from "./folioImageBounds.ts";
import { uploadFolioFile } from "./uploadFolioFile.ts";

export interface FolioUpload {
  file: File;
  projectId: number;
  /**
   * The project's root when omitted.
   */
  directoryId?: string;
}

/**
 * Puts a file of any kind in Folios: an image downscaled to what a page
 * shows, its bytes sent, and a folio of its own created for it.
 *
 * A plain function that rejects, not a `useAction`: the tree's own action
 * wraps it, and the editor needs the failure to say it where the image was
 * dropped.
 */
export const useFolioUpload = () => {
  const { tr } = useI18n();
  const folioApi = useClient<FolioController>();
  const files = useInject(FileSources);

  return async (input: FolioUpload): Promise<FolioTreeEntry> => {
    // Best-effort: anything that is not a raster image comes back untouched.
    const file = await resizeImage(input.file, {
      maxWidth: FOLIO_IMAGE_MAX_WIDTH,
    });
    const { id } = await uploadFolioFile(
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
      input.file.name,
      files,
    );
    const name = file.name.slice(-200);
    const created = await folioApi.create({
      body: {
        projectId: input.projectId,
        title: name,
        type: "file",
        fileId: id,
        directoryId: input.directoryId,
      },
    });
    // The saved row says nothing of its file, which the tree's icon and an
    // embed read at once.
    return {
      ...created,
      file: { id, name, mimeType: file.type, size: file.size },
    };
  };
};
