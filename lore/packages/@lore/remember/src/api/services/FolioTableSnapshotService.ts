import { BotSignatures } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository, DatabaseProvider } from "alepha/orm";

import { type FolioColumn, folioColumns } from "../entities/folioColumns.ts";
import { folioRows } from "../entities/folioRows.ts";
import type { RevisionOrigin } from "./FolioHistoryService.ts";
import {
  FolioTableCellService,
  type FolioTableSnapshot,
  type FolioTableSnapshotData,
  type FolioTableTarget,
} from "./FolioTableCellService.ts";

/**
 * Layer 1 domain service for table folio snapshots, restore, and duplication.
 */
export class FolioTableSnapshotService {
  protected readonly columns = $repository(folioColumns);
  protected readonly rows = $repository(folioRows);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly cells = $inject(FolioTableCellService);
  protected readonly signatures = $inject(BotSignatures);

  public async snapshot(folioId: string): Promise<FolioTableSnapshot> {
    const [columns, rows] = await Promise.all([
      this.cells.columnsOf(folioId),
      this.rows.findMany({
        where: { folioId: { eq: folioId } },
        orderBy: [{ column: "position", direction: "asc" }],
      }),
    ]);
    return { columns, rows };
  }

  public async encodeSnapshot(folioId: string): Promise<string> {
    const { columns, rows } = await this.snapshot(folioId);
    const data: FolioTableSnapshotData = {
      v: 1,
      columns: columns.map((column) => ({
        id: column.id,
        position: column.position,
        name: column.name,
        type: column.type,
        options: column.options ?? {},
      })),
      rows: rows.map((row) => ({
        id: row.id,
        number: row.number,
        position: row.position,
        cells: this.cells.liveCells(columns, row.cells),
      })),
    };
    const json = JSON.stringify(data);
    const bytes = new TextEncoder().encode(json).length;
    return bytes > FolioTableCellService.MAX_SNAPSHOT_BYTES
      ? JSON.stringify({ v: 1, tooLarge: true, bytes })
      : json;
  }

  public decodeSnapshot(raw: string): FolioTableSnapshotData | undefined {
    if (!raw) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
    const data = parsed as Partial<FolioTableSnapshotData> | null;
    if (
      !data ||
      typeof data !== "object" ||
      data.v !== 1 ||
      !Array.isArray(data.columns) ||
      !Array.isArray(data.rows)
    ) {
      return undefined;
    }
    const columns = data.columns.filter(
      (column) =>
        column &&
        typeof column.id === "string" &&
        typeof column.name === "string" &&
        typeof column.type === "string" &&
        Number.isFinite(column.position),
    );
    const rows = data.rows.filter(
      (row) =>
        row &&
        typeof row.id === "string" &&
        Number.isSafeInteger(row.number) &&
        row.number > 0 &&
        Number.isFinite(row.position),
    );
    return {
      v: 1,
      columns: columns.map((column) => ({
        ...column,
        options:
          column.options && typeof column.options === "object"
            ? column.options
            : {},
      })),
      rows: rows.map((row) => ({
        ...row,
        cells: row.cells && typeof row.cells === "object" ? row.cells : {},
      })),
    };
  }

  /**
   * `origin` is what a caller that runs this in its own transaction read
   * before opening it (`FolioHistoryService.origin`): the bot lookup
   * swallows a failed read, which would abort it on Postgres (`25P02`).
   */
  public async restoreSnapshot(
    folio: FolioTableTarget,
    data: FolioTableSnapshotData,
    userId?: string,
    origin?: RevisionOrigin,
  ): Promise<void> {
    this.cells.assertTable(folio);
    const names = new Set<string>();
    const columns = data.columns
      .slice(0, FolioTableCellService.MAX_COLUMNS)
      .filter((column) => {
        const lower = column.name.toLowerCase();
        if (names.has(lower)) return false;
        names.add(lower);
        return true;
      });
    const numbers = new Set<number>();
    const rows = data.rows
      .slice(0, FolioTableCellService.MAX_ROWS)
      .filter((row) => {
        if (numbers.has(row.number)) return false;
        numbers.add(row.number);
        return true;
      });
    const stored = columns.map((column) => ({
      ...column,
      folioId: folio.id,
      lowerName: column.name.toLowerCase(),
    })) as unknown as FolioColumn[];
    const sizes = rows.map((row) => this.cells.bytesOf(row.cells));
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const weighs = await this.cells.tableBytes(folio.id);
    if (total > weighs)
      await this.cells.assertBudget(folio.id, total - weighs, weighs);
    const bot = !userId
      ? undefined
      : origin
        ? origin.bot
        : await this.signatures.current();
    await this.database.transactional(async () => {
      // The rows are written anew, above every version the table held
      // (#Q6263): started again from 0, a row restored would carry the version
      // a page still has open, and that page's write would pass for current.
      const [newest] = await this.rows.findMany({
        where: { folioId: { eq: folio.id } },
        columns: ["version"],
        orderBy: [{ column: "version", direction: "desc" }],
        limit: 1,
      });
      const version = (newest?.version ?? 0) + 1;
      await this.rows.deleteMany({ folioId: { eq: folio.id } });
      await this.columns.deleteMany({ folioId: { eq: folio.id } });
      if (columns.length > 0) {
        await this.columns.createMany(
          columns.map((column) => ({
            id: column.id,
            folioId: folio.id,
            position: column.position,
            name: column.name,
            lowerName: column.name.toLowerCase(),
            type: column.type,
            options: column.options,
          })),
        );
      }
      if (rows.length > 0) {
        await this.rows.createMany(
          rows.map((row, index) => ({
            id: row.id,
            folioId: folio.id,
            number: row.number,
            position: row.position,
            version,
            cells: row.cells,
            searchText: this.cells.searchTextOf(stored, row.cells),
            bytes: sizes[index],
            updatedByUserId: userId,
            ...(bot ? { updatedByBot: bot } : {}),
          })),
        );
      }
    });
    const highest = Math.max(0, ...rows.map((row) => row.number));
    const current = (await this.cells.folioRowNumber.current(folio.id)) ?? 0;
    if (highest > current)
      await this.cells.folioRowNumber.reset(highest, folio.id);
  }

  public async copyTable(
    fromFolioId: string,
    toFolioId: string,
  ): Promise<void> {
    const { columns, rows } = await this.snapshot(fromFolioId);
    const ids = new Map<string, string>();
    if (columns.length) {
      const created = await this.columns.createMany(
        columns.map((column) => ({
          folioId: toFolioId,
          position: column.position,
          name: column.name,
          lowerName: column.lowerName,
          type: column.type,
          options: column.options,
        })),
      );
      columns.forEach((column, index) => ids.set(column.id, created[index].id));
    }
    if (rows.length) {
      await this.rows.createMany(
        rows.map((row) => {
          const cells: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(row.cells)) {
            const id = ids.get(key);
            if (id) cells[id] = value;
          }
          return {
            folioId: toFolioId,
            number: row.number,
            position: row.position,
            cells,
            searchText: row.searchText,
            bytes: this.cells.bytesOf(cells),
            updatedByUserId: row.updatedByUserId,
            ...(row.updatedByBot ? { updatedByBot: row.updatedByBot } : {}),
          };
        }),
      );
    }
    const highest = Math.max(
      0,
      ...rows.map((row) => row.number),
      (await this.cells.folioRowNumber.current(fromFolioId)) ?? 0,
    );
    if (highest > 0) await this.cells.folioRowNumber.reset(highest, toFolioId);
  }
}
