import { useToast } from "@alepha/ui";
import { AlephaError } from "alepha";
import {
  FileSources,
  useAction,
  useAlepha,
  useClient,
  useInject,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ZipArchive } from "alepha/system";

import type { FolioTableController } from "../../../../../api/controllers/FolioTableController.ts";
import type { FolioResource as Folio } from "../../../../../api/schemas/folioResourceSchema.ts";
import { isRowsFolio } from "../../../../../api/schemas/folioTypeSchema.ts";
import {
  folioExportFilename,
  folioMarkdownExport,
} from "../../../../../schemas/folioMarkdownExport.ts";
import { folioZipEntries } from "../../../../../schemas/folioZipExport.ts";
import { currentFolioAttachmentsAtom } from "../../../atoms/currentFolioAttachmentsAtom.ts";
import {
  triggerFolioDownload,
  triggerFolioLink,
} from "./document/triggerFolioDownload.ts";
import type { FolioDraft } from "./useFolioDraft.ts";

export interface UseFolioExportInput {
  folio?: Folio;
  draft: FolioDraft;
  isProtected: boolean;
  locked: boolean;
}

/**
 * Owns markdown, CSV, and zip-with-attachments exports for `useFolioActions`
 * (#Q5479).
 */
export const useFolioExport = (input: UseFolioExportInput) => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const toaster = useToast();
  const files = useInject(FileSources);
  const tableApi = useClient<FolioTableController>();

  const { folio, draft, isProtected, locked } = input;

  const exportZip = async (
    stem: string,
    markdown: string,
    attachments: Array<{ id: string; name: string; mimeType: string }>,
    extension: "md" | "csv" = "md",
  ): Promise<void> => {
    try {
      const fetched = await Promise.all(
        attachments.map(async (attachment) => {
          const response = await files.fetch(`/api/files/${attachment.id}`);
          if (!response.ok) {
            throw new AlephaError(`${attachment.name} (${response.status})`);
          }
          return {
            name: attachment.name,
            mimeType: attachment.mimeType,
            data: new Uint8Array(
              await response.arrayBuffer(),
            ) as Uint8Array<ArrayBuffer>,
          };
        }),
      );

      const archive = await new Response(
        new ZipArchive().create(
          folioZipEntries({
            filename: stem,
            markdown,
            extension,
            attachments: fetched,
          }),
        ),
      ).blob();

      triggerFolioDownload(`${stem}.zip`, archive, "application/zip");
    } catch (error) {
      toaster.error(
        `${tr("folios.editor.export.zip-failed")} ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  const exportTableAction = useAction<[], void>(
    {
      handler: async () => {
        if (!folio) return;
        const { csv } = await tableApi.exportFolioTable({
          params: { id: folio.id },
        });
        const stem = folioExportFilename(folio.title);
        const attachments = alepha.store.get(currentFolioAttachmentsAtom) ?? [];
        if (attachments.length === 0) {
          triggerFolioDownload(`${stem}.csv`, csv, "text/csv;charset=utf-8");
          return;
        }
        await exportZip(stem, csv, attachments, "csv");
      },
    },
    [folio, tableApi, alepha],
  );

  const exportFolio = (): void => {
    if (!folio) return;
    const file = folio.metadata?.file;
    if (file) {
      triggerFolioLink(`/api/files/${file.id}`, file.name);
      return;
    }
    if (isRowsFolio(folio.type)) {
      void exportTableAction.run();
      return;
    }
    if (isProtected && locked) {
      toaster.error(tr("folios.protected.unlock-before-edit"));
      return;
    }
    const values = draft.getLiveValues();
    const markdown = folioMarkdownExport({
      ...folio,
      title: values.title,
      summary: values.summary,
      content: values.content,
    });
    const stem = folioExportFilename(values.title);
    const attachments = alepha.store.get(currentFolioAttachmentsAtom) ?? [];
    if (attachments.length === 0) {
      triggerFolioDownload(
        `${stem}.md`,
        markdown,
        "text/markdown;charset=utf-8",
      );
      return;
    }
    void exportZip(stem, markdown, attachments);
  };

  return { exportFolio };
};
