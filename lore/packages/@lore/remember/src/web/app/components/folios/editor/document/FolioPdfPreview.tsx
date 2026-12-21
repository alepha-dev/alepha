import { AlephaError } from "alepha";
import { FileSources, useInject, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { type ReactElement, useEffect, useRef } from "react";

import type { FolioFile } from "../../../../../../api/schemas/folioFileSchema.ts";

export interface FolioPdfPreviewProps {
  file: FolioFile;
}

/**
 * A PDF in the browser's own viewer.
 *
 * Read as a blob first: the file route answers every file as a download, on
 * purpose, and a frame pointed at it would save the PDF instead of showing
 * it. The blob is typed as a PDF here, whatever the route called it, so the
 * frame can never run it as a page. `FolioPreviewPolicy` lets the page frame
 * a blob.
 */
const FolioPdfPreview = (props: FolioPdfPreviewProps): ReactElement => {
  const { tr } = useI18n();
  const files = useInject(FileSources);
  const frame = useRef<HTMLIFrameElement>(null);
  const { data, error } = useQuery<Blob>(
    {
      key: ["folioFile", props.file.id],
      staleTime: [5, "minutes"],
      handler: async () => {
        const response = await files.fetch(`/api/files/${props.file.id}`);
        if (!response.ok) {
          throw new AlephaError(`${props.file.name} (${response.status})`);
        }
        return new Blob([await response.arrayBuffer()], {
          type: "application/pdf",
        });
      },
      onError: () => {},
    },
    [props.file.id],
  );

  useEffect(() => {
    if (!data || !frame.current) return;
    const url = URL.createObjectURL(data);
    frame.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [data]);

  if (error) {
    return (
      <p className="text-muted-foreground m-auto text-sm">
        {tr("folios.file.unreadable")}
      </p>
    );
  }
  return (
    <iframe
      ref={frame}
      title={props.file.name}
      className="border-border h-full min-h-[60vh] w-full rounded-xl border"
    />
  );
};

export default FolioPdfPreview;
