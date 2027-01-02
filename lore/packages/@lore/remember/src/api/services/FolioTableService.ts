import { BestEffort, ResourceLinkService } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import type { FolioColumn } from "../entities/folioColumns.ts";
import { type FolioRowRecord, folioRows } from "../entities/folioRows.ts";
import type { FolioColumnInputOptions } from "../schemas/folioColumnInputOptionsSchema.ts";
import type { FolioColumnOperation } from "../schemas/folioColumnOperationSchema.ts";
import type { FolioColumnResource } from "../schemas/folioColumnResourceSchema.ts";
import type { FolioColumnType } from "../schemas/folioColumnTypeSchema.ts";
import type { FolioTableRow } from "../schemas/folioRowResourceSchema.ts";
import type { FolioTableView } from "../schemas/folioTableViewSchema.ts";
import { FolioCellCodec } from "./FolioCellCodec.ts";
import {
  FolioHistoryService,
  type RevisionOrigin,
} from "./FolioHistoryService.ts";
import { FolioLive } from "./FolioLive.ts";
import {
  type FolioRowInput,
  type FolioRowQuery,
  FolioTableCellService,
  type FolioTableSnapshot,
  type FolioTableSnapshotData,
  type FolioTableTarget,
} from "./FolioTableCellService.ts";
import { FolioTableColumnService } from "./FolioTableColumnService.ts";
import {
  type FolioRowHit,
  FolioTableQueryService,
} from "./FolioTableQueryService.ts";
import { FolioTableRowService } from "./FolioTableRowService.ts";
import { FolioTableSnapshotService } from "./FolioTableSnapshotService.ts";

export type {
  FolioRowInput,
  FolioRowQuery,
  FolioTableSnapshot,
  FolioTableSnapshotData,
  FolioTableTarget,
};

/**
 * Owns a table folio's columns and rows (#E144, #Q3511): public delegating
 * facade over the 2-layer table services (`FolioTableCellService` +
 * `FolioTableColumnService`, `FolioTableRowService`,
 * `FolioTableSnapshotService`, `FolioTableQueryService`), coordinating history
 * recording and reference-link sync.
 */
export class FolioTableService {
  public static readonly MAX_COLUMNS = FolioTableCellService.MAX_COLUMNS;
  public static readonly MAX_ROWS = FolioTableCellService.MAX_ROWS;
  public static readonly MAX_CHOICES = FolioTableCellService.MAX_CHOICES;
  public static readonly MAX_BATCH = FolioTableCellService.MAX_BATCH;
  public static readonly NEXT_READS = FolioTableCellService.NEXT_READS;
  public static readonly MAX_CHOICE_LABEL =
    FolioTableCellService.MAX_CHOICE_LABEL;
  public static readonly MAX_SNAPSHOT_BYTES =
    FolioTableCellService.MAX_SNAPSHOT_BYTES;
  public static readonly MAX_TABLE_BYTES =
    FolioTableCellService.MAX_TABLE_BYTES;

  protected readonly rows = $repository(folioRows);
  protected readonly codec = $inject(FolioCellCodec);
  protected readonly history = $inject(FolioHistoryService);
  protected readonly links = $inject(ResourceLinkService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly cellService = $inject(FolioTableCellService);
  protected readonly columnService = $inject(FolioTableColumnService);
  protected readonly rowService = $inject(FolioTableRowService);
  protected readonly snapshotService = $inject(FolioTableSnapshotService);
  protected readonly queryService = $inject(FolioTableQueryService);
  protected readonly live = $inject(FolioLive);

  public assertTable(folio: FolioTableTarget): void {
    this.cellService.assertTable(folio);
  }

  public async columnsOf(folioId: string): Promise<FolioColumn[]> {
    return this.cellService.columnsOf(folioId);
  }

  public columnResource(column: FolioColumn): FolioColumnResource {
    return this.cellService.columnResource(column);
  }

  public rowResource(
    columns: FolioColumn[],
    row: FolioRowRecord,
  ): FolioTableRow {
    return this.cellService.rowResource(columns, row);
  }

  public async rowCount(folioId: string): Promise<number> {
    return this.rowService.rowCount(folioId);
  }

  public async listRows(
    folio: FolioTableTarget,
    query: FolioRowQuery = {},
  ): Promise<{
    columns: FolioColumn[];
    rows: FolioTableRow[];
    total: number;
  }> {
    return this.queryService.listRows(folio, query);
  }

  public async snapshot(folioId: string): Promise<FolioTableSnapshot> {
    return this.snapshotService.snapshot(folioId);
  }

  public async cellsLostByRetype(
    folio: FolioTableTarget,
    columnRef: string,
    type: FolioColumnType,
    options?: FolioColumnInputOptions,
  ): Promise<number> {
    return this.columnService.cellsLostByRetype(
      folio,
      columnRef,
      type,
      options,
    );
  }

  public resolveColumn(columns: FolioColumn[], ref: string): FolioColumn {
    return this.cellService.resolveColumn(columns, ref);
  }

  public async copyTable(
    fromFolioId: string,
    toFolioId: string,
    projectId?: number,
  ): Promise<void> {
    await this.snapshotService.copyTable(fromFolioId, toFolioId);
    if (projectId !== undefined) {
      await this.syncReferenceLinks({
        id: toFolioId,
        projectId,
        type: "table",
      });
    }
  }

  public defaultColumns(
    type: string,
  ): Array<{ name: string; type: FolioColumnType }> {
    return this.columnService.defaultColumns(type);
  }

  public async seedColumns(
    folio: FolioTableTarget,
    inputs: Array<{
      name: string;
      type: FolioColumnType;
      options?: FolioColumnInputOptions;
    }>,
  ): Promise<FolioColumnResource[]> {
    const wanted = inputs.length ? inputs : this.defaultColumns(folio.type);
    return this.applyColumnOperations(
      folio,
      wanted.map((input) => ({ op: "add" as const, ...input })),
    );
  }

  public async applyColumnOperations(
    folio: FolioTableTarget,
    operations: FolioColumnOperation[],
    userId?: string,
    page?: string,
  ): Promise<FolioColumnResource[]> {
    return this.recorded(
      folio,
      userId,
      () => this.columnService.writeApplyColumnOperations(folio, operations),
      { links: "always", page },
    );
  }

  public async addRows(
    folio: FolioTableTarget,
    inputs: FolioRowInput[],
    userId?: string,
    page?: string,
  ): Promise<FolioTableRow[]> {
    return this.recorded(
      folio,
      userId,
      () => this.rowService.writeAddRows(folio, inputs, userId),
      { page },
    );
  }

  public async updateRow(
    folio: FolioTableTarget,
    number: number,
    cells: Record<string, unknown>,
    opts: { version?: number; userId?: string; page?: string } = {},
  ): Promise<{ row: FolioTableRow; replaced: string[] }> {
    return this.recorded(
      folio,
      opts.userId,
      () => this.rowService.writeUpdateRow(folio, number, cells, opts),
      { page: opts.page },
    );
  }

  public async moveRow(
    folio: FolioTableTarget,
    number: number,
    to: { before?: number; after?: number },
    userId?: string,
    page?: string,
  ): Promise<FolioTableRow> {
    return this.recorded(
      folio,
      userId,
      () => this.rowService.writeMoveRow(folio, number, to, userId),
      { page },
    );
  }

  public async deleteRows(
    folio: FolioTableTarget,
    numbers: number[],
    userId?: string,
    page?: string,
  ): Promise<number[]> {
    return this.recorded(
      folio,
      userId,
      () => this.rowService.writeDeleteRows(folio, numbers),
      { page },
    );
  }

  protected async recorded<T>(
    folio: FolioTableTarget,
    userId: string | undefined,
    write: () => Promise<T>,
    options: { links?: "always" | "ifReference"; page?: string } = {},
  ): Promise<T> {
    const { links = "ifReference", page } = options;
    this.assertTable(folio);
    if (!userId || folio.title === undefined) {
      const result = await write();
      await this.bestEffort.finish(async () => {
        await this.syncReferenceLinks(folio, links);
        if (userId) await this.announce(folio, undefined, page);
      });
      return result;
    }
    const plan = await this.history.prepareRevisionLazy(
      folio.id,
      userId,
      "edit",
      () => this.encodeSnapshot(folio.id),
    );
    const result = await write();
    const { title, summary = "" } = folio;
    // The rows are saved: what follows them finishes, client or not (#Q6942).
    await this.bestEffort.finish(async () => {
      const [readers] = await Promise.all([
        this.live.readersOf(folio.projectId),
        this.history.recordRevision(
          { id: folio.id, title, summary },
          userId,
          plan,
        ),
        this.syncReferenceLinks(folio, links),
      ]);
      await this.announce(folio, readers, page);
    });
    return result;
  }

  /**
   * Rows and columns are not the folio's own row, so the frame carries no
   * `updatedAt`: the page tells its own writes by the mark it sent.
   */
  protected async announce(
    folio: FolioTableTarget,
    readers?: string[],
    page?: string,
  ): Promise<void> {
    await this.live.changed(
      {
        projectId: folio.projectId,
        folioId: folio.id,
        ...(page ? { page } : {}),
      },
      readers,
    );
  }

  public async syncReferenceLinks(
    folio: FolioTableTarget,
    mode: "always" | "ifReference" = "always",
  ): Promise<void> {
    const columns = (await this.columnsOf(folio.id)).filter(
      (column) => this.codec.typeOf(column) === "reference",
    );
    if (columns.length === 0 && mode === "ifReference") return;
    const codes = new Set<string>();
    if (columns.length) {
      const rows = await this.rows.findMany({
        where: { folioId: { eq: folio.id } },
        columns: ["cells"],
      });
      for (const row of rows) {
        for (const column of columns) {
          const value = this.codec.read(column, row.cells?.[column.id]);
          if (typeof value === "string") codes.add(value);
        }
      }
    }
    await this.links.syncLinks(
      { kind: "folio", id: folio.id, projectId: folio.projectId },
      [...codes].map((code) => `[[${code}]]`).join(" "),
    );
  }

  public async searchRows(
    projectId: number,
    needle: string,
    limit = 50,
  ): Promise<FolioRowHit[]> {
    return this.queryService.searchRows([projectId], needle, limit);
  }

  /**
   * {@link searchRows} over several projects at once, `limit` in each.
   */
  public async searchRowsIn(
    projectIds: readonly number[],
    needle: string,
    limit: number,
  ): Promise<FolioRowHit[]> {
    return this.queryService.searchRows(projectIds, needle, limit);
  }

  public rowText(
    columns: FolioColumn[],
    stored: Record<string, unknown>,
  ): string {
    return this.cellService.rowText(columns, stored);
  }

  public async encodeSnapshot(folioId: string): Promise<string> {
    return this.snapshotService.encodeSnapshot(folioId);
  }

  public decodeSnapshot(raw: string): FolioTableSnapshotData | undefined {
    return this.snapshotService.decodeSnapshot(raw);
  }

  /**
   * Puts a revision's columns and rows back. It joins the caller's
   * transaction, so the links of its reference columns are the caller's to
   * sync once that is committed ({@link syncReferenceLinks}).
   */
  public async restoreSnapshot(
    folio: FolioTableTarget,
    data: FolioTableSnapshotData,
    userId?: string,
    origin?: RevisionOrigin,
  ): Promise<void> {
    await this.snapshotService.restoreSnapshot(folio, data, userId, origin);
  }

  public async viewOf(
    folio: { id: string; type: string },
    columns?: FolioColumn[],
  ): Promise<FolioTableView> {
    return this.queryService.viewOf(folio, columns);
  }

  public resolveView(
    folioType: string,
    columns: FolioColumn[],
    stored?: { dateColumnId?: string; titleColumnId?: string },
  ): FolioTableView {
    return this.queryService.resolveView(folioType, columns, stored);
  }

  public async tablesOf(
    targetFolios: Array<{ id: string; type: string }>,
  ): Promise<
    Map<
      string,
      { columns: FolioColumn[]; rows: FolioTableRow[]; view: FolioTableView }
    >
  > {
    return this.queryService.tablesOf(targetFolios);
  }

  public async setView(
    folio: FolioTableTarget,
    input: {
      dateColumnId?: string;
      titleColumnId?: string;
    },
  ): Promise<FolioTableView> {
    const view = await this.queryService.setView(folio, input);
    await this.announce(folio);
    return view;
  }

  public bytesOf(cells: Record<string, unknown>): number {
    return this.cellService.bytesOf(cells);
  }

  public async tableBytes(folioId: string): Promise<number> {
    return this.cellService.tableBytes(folioId);
  }

  public searchTextOf(
    columns: FolioColumn[],
    stored: Record<string, unknown>,
  ): string {
    return this.cellService.searchTextOf(columns, stored);
  }
}
