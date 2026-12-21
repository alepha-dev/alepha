import { Button, SessionImage } from "@alepha/ui";
import { formatAttachmentBytes } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Download } from "lucide-react";
import type { ReactElement } from "react";

import type { FolioFile } from "../../../../../../api/schemas/folioFileSchema.ts";
import FolioIcon from "../../FolioIcon.tsx";
import { folioIconKind, isPdf } from "../../folioIconKind.ts";
import FolioPdfPreview from "./FolioPdfPreview.tsx";
import { triggerFolioLink } from "./triggerFolioDownload.ts";

export interface FolioFileDocumentProps {
  file: FolioFile;
}

/**
 * A file folio's page (#Q5962): an image or a PDF shown as it is, any other
 * file by its name with its download.
 */
const FolioFileDocument = (props: FolioFileDocumentProps): ReactElement => {
  const { tr } = useI18n();
  const { file } = props;
  const href = `/api/files/${file.id}`;

  if (file.mimeType.startsWith("image/")) {
    return (
      <div
        data-slot="folio-file"
        className="flex min-h-full items-center justify-center p-6"
      >
        <SessionImage
          src={href}
          alt={file.name}
          className="border-border max-h-full max-w-full rounded-xl border object-contain"
        />
      </div>
    );
  }

  if (isPdf(file)) {
    return (
      <div data-slot="folio-file" className="flex h-full min-h-0 p-6">
        <FolioPdfPreview file={file} />
      </div>
    );
  }

  return (
    <div
      data-slot="folio-file"
      className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <FolioIcon
        kind={folioIconKind({ type: "file", file })}
        className="size-10"
      />
      <div className="flex max-w-full flex-col gap-0.5">
        <span className="truncate font-medium">{file.name}</span>
        <span className="text-muted-foreground text-sm">
          {formatAttachmentBytes(file.size)}
        </span>
      </div>
      <Button
        type="button"
        variant="outlined"
        onClick={() => triggerFolioLink(href, file.name)}
      >
        <Download className="size-4" />
        {tr("folios.file.download")}
      </Button>
    </div>
  );
};

export default FolioFileDocument;
