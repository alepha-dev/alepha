import type { ExportFilters } from "../schemas/exportFiltersSchema.ts";
import type { ExportFormat } from "../schemas/exportFormatSchema.ts";
import type { ExportKind } from "../schemas/exportKindSchema.ts";
import type { ExportLeftOut } from "../schemas/exportLeftOutSchema.ts";
import type { ExportManifest } from "../schemas/exportManifestSchema.ts";

/**
 * One file of a project export (#E198), at its path inside the bundle.
 *
 * `data` is called when the archive reaches the file, never before: a
 * Markdown file is rendered, and an attachment opened, one at a time, so a
 * project's export never holds every file at once.
 */
export interface ExportFile {
  path: string;
  data: () => Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array<ArrayBuffer>>;
  /**
   * `store` for bytes already compressed (an image, a PDF). Defaults to
   * `deflate`.
   */
  method?: "store" | "deflate";
}

/**
 * What one kind's writer hands the bundle: its files, how many of the kind
 * it wrote (attachments counted apart), and what it left out.
 */
export interface ExportPart {
  kind: ExportKind;
  files: ExportFile[];
  count: number;
  attachments: number;
  leftOut: ExportLeftOut[];
}

/**
 * Puts a project export together (#E198): the files every kind wrote, then
 * `manifest.json`, which says what the bundle holds and what it left out.
 *
 * Pure: it reads nothing and checks no permission. The export job reads and
 * gates; the kinds' writers write; this assembles.
 */
export class ExportBundle {
  /**
   * The bundle's files in archive order: `manifest.json` first, so a reader
   * opening the archive meets it before anything else, then each part's
   * files in the order the parts were given.
   */
  public files(
    parts: ExportPart[],
    meta: {
      project: ExportManifest["project"];
      format: ExportFormat;
      filters: ExportFilters;
      generatedAt: string;
      exportedBy: string;
    },
  ): ExportFile[] {
    const manifest = this.manifest(parts, meta);
    const encoded = new TextEncoder().encode(
      `${JSON.stringify(manifest, null, 2)}\n`,
    ) as Uint8Array<ArrayBuffer>;
    return [
      { path: "manifest.json", data: () => encoded },
      ...parts.flatMap((part) => part.files),
    ];
  }

  /**
   * The manifest of a bundle made of these parts.
   */
  public manifest(
    parts: ExportPart[],
    meta: {
      project: ExportManifest["project"];
      format: ExportFormat;
      filters: ExportFilters;
      generatedAt: string;
      exportedBy: string;
    },
  ): ExportManifest {
    const count = (kind: ExportKind) =>
      parts
        .filter((part) => part.kind === kind)
        .reduce((total, part) => total + part.count, 0);
    return {
      version: 1,
      project: meta.project,
      kinds: [...new Set(parts.map((part) => part.kind))],
      format: meta.format,
      filters: meta.filters,
      generatedAt: meta.generatedAt,
      exportedBy: meta.exportedBy,
      counts: {
        quests: count("quests"),
        epics: count("epics"),
        folios: count("folios"),
        attachments: parts.reduce((total, part) => total + part.attachments, 0),
      },
      leftOut: parts.flatMap((part) => part.leftOut),
    };
  }

  /**
   * A text file of the bundle, encoded when the archive reaches it.
   */
  public text(path: string, render: () => string): ExportFile {
    return {
      path,
      data: () => new TextEncoder().encode(render()) as Uint8Array<ArrayBuffer>,
    };
  }

  /**
   * A text file of the bundle whose content is read when the archive reaches
   * it: `render` may read the database (a page of rows, through
   * `ExportPages`).
   */
  public lazyText(path: string, render: () => Promise<string>): ExportFile {
    return {
      path,
      data: () => {
        let done = false;
        return new ReadableStream<Uint8Array<ArrayBuffer>>({
          pull: async (controller) => {
            if (done) {
              controller.close();
              return;
            }
            done = true;
            controller.enqueue(
              new TextEncoder().encode(
                await render(),
              ) as Uint8Array<ArrayBuffer>,
            );
          },
        });
      },
    };
  }
}
