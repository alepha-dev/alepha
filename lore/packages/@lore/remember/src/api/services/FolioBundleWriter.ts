import { FolioCsv, type FolioCsvColumn } from "@alepha/lore/csv";
import { ExportBundle, type ExportFile } from "@lore/core/api";
import type { ExportLeftOut } from "@lore/core/schemas";
import { $inject } from "alepha";

import { folioAssetPath } from "../../schemas/folioAssetReference.ts";
import { folioMarkdownExport } from "../../schemas/folioMarkdownExport.ts";
import { isAlreadyCompressed } from "../../schemas/folioZipExport.ts";
import type { FolioType } from "../schemas/folioTypeSchema.ts";

/**
 * One folio as a project export writes it (#E198), already read.
 */
export interface FolioExportInput {
  shortId: number;
  title: string;
  summary?: string;
  pinned?: boolean;
  createdAt: string;
  updatedAt: string;
  type: FolioType;
  /**
   * Its content is ciphertext only its passphrase opens: left out.
   */
  protected: boolean;
  /**
   * A text folio's Markdown, or how to read it when the archive reaches it.
   */
  content: string | (() => Promise<string>);
  /**
   * A table or calendar folio's columns and rows, or how to read them when
   * the archive reaches them.
   */
  table?: FolioExportTable | (() => Promise<FolioExportTable>);
  attachments: Array<{
    name: string;
    mimeType: string;
    /**
     * Opens the attachment's bytes, when the archive reaches them.
     */
    open: () => ReadableStream<Uint8Array<ArrayBuffer>>;
  }>;
}

/**
 * A table or calendar folio's columns and rows, for its CSV.
 */
export interface FolioExportTable {
  columns: FolioCsvColumn[];
  rows: Array<{ cells: Record<string, unknown> }>;
}

/**
 * Writes a folio into a project export (#E198): a text folio as
 * `folios/F<n>.md`, through `folioMarkdownExport`, the one Markdown a folio
 * is exported as anywhere; a table or calendar as `folios/F<n>.csv`, through
 * `FolioCsv`, the module the folio's own CSV export and the CLI use; its
 * attachments under `folios/F<n>/`; a file folio as its file there, beside a
 * `folios/F<n>.md` holding its title and summary and naming the file.
 *
 * A folio's Markdown names an attachment `assets/<name>`, which is where the
 * single-folio `.zip` puts it. In a bundle every folio has its own folder, so
 * those references are pointed at `F<n>/<name>`: the unzipped bundle still
 * opens in any Markdown viewer.
 *
 * A protected folio writes nothing and is named in the manifest: its content
 * is ciphertext, and the server never holds the passphrase.
 *
 * Pure: no read, no permission check.
 */
export class FolioBundleWriter {
  protected readonly bundle = $inject(ExportBundle);
  protected readonly csv = new FolioCsv();

  public write(folio: FolioExportInput): {
    files: ExportFile[];
    attachments: number;
    leftOut: ExportLeftOut[];
  } {
    const ref = `F${folio.shortId}`;
    if (folio.protected) {
      return {
        files: [],
        attachments: 0,
        leftOut: [
          { kind: "folios", ref, title: folio.title, reason: "protected" },
        ],
      };
    }

    const files: ExportFile[] = [];
    if (folio.type === "text") {
      const render = (content: string) =>
        folioMarkdownExport({
          shortId: folio.shortId,
          title: folio.title,
          summary: folio.summary ?? "",
          pinned: folio.pinned,
          createdAt: folio.createdAt,
          updatedAt: folio.updatedAt,
          content: this.pointAssets(content, ref),
        });
      const content = folio.content;
      files.push(
        typeof content === "function"
          ? this.bundle.lazyText(`folios/${ref}.md`, async () =>
              render(await content()),
            )
          : this.bundle.text(`folios/${ref}.md`, () => render(content)),
      );
    } else if (folio.type === "file") {
      const file = folio.attachments[0];
      files.push(
        this.bundle.text(`folios/${ref}.md`, () =>
          folioMarkdownExport({
            shortId: folio.shortId,
            title: folio.title,
            summary: folio.summary ?? "",
            createdAt: folio.createdAt,
            updatedAt: folio.updatedAt,
            content: file
              ? this.pointAssets(
                  `[${file.name.replace(/[\\[\]]/g, "\\$&")}](${folioAssetPath(file.name)})`,
                  ref,
                )
              : "",
          }),
        ),
      );
    } else {
      const table = folio.table ?? { columns: [], rows: [] };
      files.push(
        typeof table === "function"
          ? this.bundle.lazyText(`folios/${ref}.csv`, async () =>
              this.csv.fromTable(await table()),
            )
          : this.bundle.text(`folios/${ref}.csv`, () =>
              this.csv.fromTable(table),
            ),
      );
    }

    for (const attachment of folio.attachments) {
      files.push({
        path: `folios/${ref}/${attachment.name}`,
        data: attachment.open,
        method: isAlreadyCompressed(attachment) ? "store" : "deflate",
      });
    }

    return { files, attachments: folio.attachments.length, leftOut: [] };
  }

  /**
   * `assets/<name>` in a Markdown link, an image or an HTML `src`, pointed
   * at the folio's own folder in the bundle.
   */
  public pointAssets(content: string, ref: string): string {
    return content
      .replace(/(\]\(\s*<?)assets\//g, `$1${ref}/`)
      .replace(/((?:src|href)=["'])assets\//g, `$1${ref}/`);
  }
}
