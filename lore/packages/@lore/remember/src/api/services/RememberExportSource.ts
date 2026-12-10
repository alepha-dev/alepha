import {
  BoundParameters,
  type ExportFile,
  ExportPages,
  type ExportPart,
  type ExportReadRequest,
  ExportSourceRegistry,
  ResourceLinkService,
} from "@lore/core/api";
import type { ExportLeftOut } from "@lore/core/schemas";
import { $inject } from "alepha";
import { AlephaError } from "alepha";
import { FileService, files } from "alepha/api/files";
import { $repository } from "alepha/orm";

import { folioAttachments } from "../entities/folioAttachments.ts";
import { folios } from "../entities/folios.ts";
import { FolioBundleWriter } from "./FolioBundleWriter.ts";
import { FolioTableService } from "./FolioTableService.ts";

/**
 * Remember's kind of a project export (#E198): `folios`, registered on
 * core's `ExportSourceRegistry`. Each folio is written by
 * `FolioBundleWriter`; a protected one is left out and named, an attachment
 * whose file row is gone too.
 */
export class RememberExportSource {
  protected readonly registry = $inject(ExportSourceRegistry);
  protected readonly folios = $repository(folios);
  protected readonly attachments = $repository(folioAttachments);
  protected readonly files = $repository(files);
  protected readonly fileService = $inject(FileService);
  protected readonly tables = $inject(FolioTableService);
  protected readonly links = $inject(ResourceLinkService);
  protected readonly bound = $inject(BoundParameters);
  protected readonly writer = $inject(FolioBundleWriter);

  constructor() {
    this.registry.register({
      kind: "folios",
      capability: "remember",
      permission: "folio:read",
      formats: ["md"],
      native: "md",
      read: (request) => this.read(request),
    });
  }

  protected async read(request: ExportReadRequest): Promise<ExportPart> {
    const { filters } = request;
    const picked = filters.folios ? new Set(filters.folios) : undefined;
    const filed =
      request.epicId !== undefined
        ? new Set(
            await this.links.filedChildren(
              { kind: "epic", id: request.epicId },
              "folio",
            ),
          )
        : undefined;
    if (filed && filed.size === 0) {
      return {
        kind: "folios",
        files: [],
        count: 0,
        attachments: 0,
        leftOut: [],
      };
    }

    const rows = (
      await this.folios.findMany({
        where: {
          projectId: { eq: request.projectId },
          ...(filters.since ? { updatedAt: { gte: filters.since } } : {}),
        },
        orderBy: "shortId",
        // No body: `content` is read a page at a time as the archive
        // reaches it, and `searchText` is never read.
        columns: [
          "id",
          "projectId",
          "shortId",
          "title",
          "summary",
          "pinned",
          "createdAt",
          "updatedAt",
          "type",
          "protected",
        ],
      })
    ).filter(
      (folio) =>
        (!filed || filed.has(folio.id)) &&
        (!picked || picked.has(folio.shortId)),
    );

    const attachments = await this.attachmentsOf(request.projectId, rows);

    const out: ExportFile[] = [];
    const leftOut: ExportLeftOut[] = [...attachments.leftOut];
    let count = 0;
    let attachmentCount = 0;
    const bodies = new ExportPages<string, string>(
      rows
        .filter((folio) => folio.type === "text" && !folio.protected)
        .map((folio) => folio.id),
      this.bound.limit,
      async (ids) =>
        new Map(
          (
            await this.folios.findMany({
              where: { id: { inArray: ids } },
              columns: ["id", "content"],
            })
          ).map((folio) => [folio.id, folio.content]),
        ),
    );

    for (const folio of rows) {
      const written = this.writer.write({
        shortId: folio.shortId,
        title: folio.title,
        summary: folio.summary,
        pinned: folio.pinned,
        createdAt: new Date(folio.createdAt).toISOString(),
        updatedAt: new Date(folio.updatedAt).toISOString(),
        type: folio.type,
        protected: folio.protected,
        content: async () => (await bodies.get(folio.id)) ?? "",
        table: async () => {
          const { columns, rows } = await this.tables.listRows(folio);
          return {
            columns: columns.map((column) =>
              this.tables.columnResource(column),
            ),
            rows,
          };
        },
        attachments: (attachments.byFolio.get(folio.id) ?? []).map(
          (attachment) => ({
            name: attachment.name,
            mimeType: attachment.mimeType,
            open: () =>
              this.open(attachment.fileId, folio.shortId, attachment.name),
          }),
        ),
      });
      out.push(...written.files);
      leftOut.push(...written.leftOut);
      if (!folio.protected) count += 1;
      attachmentCount += written.attachments;
    }

    return {
      kind: "folios",
      files: out,
      count,
      attachments: attachmentCount,
      leftOut,
    };
  }

  /**
   * The attachments of these folios with their stored type, and those whose
   * file row is gone, named as left out.
   */
  protected async attachmentsOf(
    projectId: number,
    rows: Array<{ id: string; shortId: number; protected: boolean }>,
  ) {
    const wanted = new Map(rows.map((folio) => [folio.id, folio]));
    const all = (
      await this.attachments.findMany({
        where: { projectId: { eq: projectId } },
        orderBy: "shortId",
      })
    ).filter((attachment) => {
      const folio = wanted.get(attachment.folioId);
      return folio && !folio.protected;
    });
    const stored = new Map(
      (
        await this.bound.collect(
          all.map((attachment) => attachment.fileId),
          (batch) =>
            this.files.findMany({
              where: { id: { inArray: batch } },
              columns: ["id", "mimeType"],
            }),
        )
      ).map((file) => [file.id, file.mimeType]),
    );

    const byFolio = new Map<
      string,
      Array<{ fileId: string; name: string; mimeType: string }>
    >();
    const leftOut: ExportLeftOut[] = [];
    for (const attachment of all) {
      const mimeType = stored.get(attachment.fileId);
      const folio = wanted.get(attachment.folioId)!;
      if (!mimeType) {
        leftOut.push({
          kind: "folios",
          ref: `folios/F${folio.shortId}/${attachment.name}`,
          reason: "unreadable",
        });
        continue;
      }
      const list = byFolio.get(attachment.folioId) ?? [];
      list.push({ fileId: attachment.fileId, name: attachment.name, mimeType });
      byFolio.set(attachment.folioId, list);
    }
    return { byFolio, leftOut };
  }

  /**
   * An attachment's bytes, read when the archive reaches it, one at a time.
   */
  protected open(
    fileId: string,
    shortId: number,
    name: string,
  ): ReadableStream<Uint8Array<ArrayBuffer>> {
    let read = false;
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: async (controller) => {
        if (read) {
          controller.close();
          return;
        }
        read = true;
        try {
          const file = await this.fileService.streamFile(fileId);
          controller.enqueue(
            new Uint8Array(await file.arrayBuffer()) as Uint8Array<ArrayBuffer>,
          );
        } catch (error) {
          controller.error(
            new AlephaError(
              `Attachment folios/F${shortId}/${name} could not be read: ${
                error instanceof Error ? error.message : String(error)
              }`,
            ),
          );
        }
      },
    });
  }
}
