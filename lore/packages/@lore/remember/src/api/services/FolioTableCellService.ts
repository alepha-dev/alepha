import { ResourceRegistry } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository, $sequence } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type FolioColumn, folioColumns } from "../entities/folioColumns.ts";
import { type FolioRowRecord, folioRows } from "../entities/folioRows.ts";
import type { FolioCellValue } from "../schemas/folioCellValueSchema.ts";
import type { FolioColumnResource } from "../schemas/folioColumnResourceSchema.ts";
import type { FolioRowFilter } from "../schemas/folioRowFilterSchema.ts";
import type { FolioTableRow } from "../schemas/folioRowResourceSchema.ts";
import { type FolioType, isRowsFolio } from "../schemas/folioTypeSchema.ts";
import { FolioCellCodec } from "./FolioCellCodec.ts";

/**
 * The folio a table operation acts on: enough of the row to check that it is
 * a table and to resolve references in its project.
 */
export interface FolioTableTarget {
  id: string;
  projectId: number;
  type: FolioType;
  title?: string;
  summary?: string;
}

/**
 * A table as a revision snapshot stores it, in `contentSnapshot` (#Q3513).
 */
export interface FolioTableSnapshotData {
  v: 1;
  columns: Array<{
    id: string;
    position: number;
    name: string;
    type: string;
    options: Record<string, unknown>;
  }>;
  rows: Array<{
    id: string;
    number: number;
    position: number;
    cells: Record<string, unknown>;
  }>;
}

/**
 * One row to add: its cells keyed by column id or name, and where it goes.
 */
export interface FolioRowInput {
  cells: Record<string, unknown>;
  after?: number;
}

/**
 * A query over a table's rows.
 */
export interface FolioRowQuery {
  where?: FolioRowFilter[];
  sort?: { column: string; direction?: "asc" | "desc" };
  limit?: number;
  offset?: number;
}

/**
 * The folio's columns and rows as stored, raw, for history and duplication.
 */
export interface FolioTableSnapshot {
  columns: FolioColumn[];
  rows: FolioRowRecord[];
}

/**
 * Layer 0 leaf service for table folios: column/row mapping, cell coercion,
 * reference validation, byte budgets, search text, and the `folioRowNumber`
 * sequence.
 */
export class FolioTableCellService {
  public static readonly MAX_COLUMNS = 50;
  public static readonly MAX_ROWS = 2000;
  public static readonly MAX_CHOICES = 50;
  public static readonly MAX_BATCH = 100;
  public static readonly NEXT_READS = 4;
  public static readonly MAX_CHOICE_LABEL = 100;
  public static readonly MAX_SNAPSHOT_BYTES = 1_800_000;
  public static readonly MAX_TABLE_BYTES = 1_500_000;

  protected readonly columns = $repository(folioColumns);
  protected readonly rows = $repository(folioRows);
  protected readonly codec = $inject(FolioCellCodec);
  protected readonly resources = $inject(ResourceRegistry);

  /**
   * Per-folio row numbers. Must keep exact property name `folioRowNumber` so
   * `alepha_sequences.name` stays stable.
   */
  public readonly folioRowNumber = $sequence();

  public assertTable(folio: FolioTableTarget): void {
    if (!isRowsFolio(folio.type)) {
      throw new BadRequestError(
        folio.type === "file"
          ? "This folio is not a table: it is a file. Download it instead."
          : "This folio is not a table: its body is Markdown. Use the folio's content instead.",
      );
    }
  }

  public async columnsOf(folioId: string): Promise<FolioColumn[]> {
    return this.columns.findMany({
      where: { folioId: { eq: folioId } },
      orderBy: [
        { column: "position", direction: "asc" },
        { column: "createdAt", direction: "asc" },
      ],
    });
  }

  public columnResource(column: FolioColumn): FolioColumnResource {
    return {
      id: column.id,
      position: column.position,
      name: column.name,
      type: this.codec.typeOf(column),
      options: this.codec.optionsOf(column),
    };
  }

  public rowResource(
    columns: FolioColumn[],
    row: FolioRowRecord,
  ): FolioTableRow {
    return {
      id: row.id,
      number: row.number,
      position: row.position,
      version: row.version,
      cells: this.readCells(columns, row.cells),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      updatedByUserId: row.updatedByUserId,
      ...(row.updatedByBot ? { updatedByBot: row.updatedByBot } : {}),
    };
  }

  public resolveColumn(columns: FolioColumn[], ref: string): FolioColumn {
    const byId = columns.find((column) => column.id === ref);
    if (byId) return byId;
    const lower = ref.trim().toLowerCase();
    const byName = columns.find((column) => column.lowerName === lower);
    if (byName) return byName;
    throw new BadRequestError(
      columns.length === 0
        ? `No column "${ref}": this table has no columns yet.`
        : `No column "${ref}". This table's columns are: ${columns.map((column) => `"${column.name}"`).join(", ")}.`,
    );
  }

  public readCells(
    columns: FolioColumn[],
    stored: Record<string, unknown>,
  ): Record<string, FolioCellValue> {
    const cells: Record<string, FolioCellValue> = {};
    for (const column of columns) {
      cells[column.id] = this.codec.read(column, stored?.[column.id]);
    }
    return cells;
  }

  public liveCells(
    columns: FolioColumn[],
    stored: Record<string, unknown>,
  ): Record<string, unknown> {
    const cells: Record<string, unknown> = {};
    for (const column of columns) {
      const value = stored?.[column.id];
      if (value !== undefined && value !== null) cells[column.id] = value;
    }
    return cells;
  }

  public bytesOf(cells: Record<string, unknown>): number {
    return new TextEncoder().encode(JSON.stringify(cells)).length;
  }

  public async tableBytes(folioId: string): Promise<number> {
    const [total] = await this.rows.aggregate({
      select: { bytes: { sum: true } },
      where: { folioId: { eq: folioId } },
    });
    return Number(total?.bytes.sum ?? 0);
  }

  public async assertBudget(
    folioId: string,
    added: number,
    current?: number,
  ): Promise<void> {
    if (added <= 0) return;
    const before = current ?? (await this.tableBytes(folioId));
    if (before + added <= FolioTableCellService.MAX_TABLE_BYTES) return;
    const kb = (bytes: number) =>
      `${Math.ceil(bytes / 1000).toLocaleString("en-US")} KB`;
    throw new BadRequestError(
      `A table holds at most ${kb(FolioTableCellService.MAX_TABLE_BYTES)} of cells, so every revision can keep a copy of it: this one holds ${kb(before)}, and this write adds ${kb(added)}. Delete rows or shorten cells first.`,
    );
  }

  public async prepareCells(
    folio: FolioTableTarget,
    columns: FolioColumn[],
    inputs: Array<{ label: string; cells: Record<string, unknown> }>,
    partial = false,
  ): Promise<Array<Record<string, FolioCellValue>>> {
    const references: Array<{
      label: string;
      column: FolioColumn;
      code: string;
    }> = [];
    const prepared = inputs.map((input) => {
      const cells: Record<string, FolioCellValue> = {};
      for (const [key, raw] of Object.entries(input.cells ?? {})) {
        const column = this.resolveColumn(columns, key);
        const coerced = this.codec.coerce(column, raw);
        if (!coerced.ok) {
          throw new BadRequestError(
            `${input.label}, column "${column.name}": expected ${coerced.expected}, got ${this.describeValue(raw)}.`,
          );
        }
        if (coerced.value === null && !partial) continue;
        cells[column.id] = coerced.value;
        if (
          coerced.value !== null &&
          this.codec.typeOf(column) === "reference"
        ) {
          references.push({
            label: input.label,
            column,
            code: String(coerced.value),
          });
        }
      }
      return cells;
    });
    await this.checkReferences(folio.projectId, references);
    return prepared;
  }

  public async checkReferences(
    projectId: number,
    references: Array<{ label: string; column: FolioColumn; code: string }>,
  ): Promise<void> {
    if (references.length === 0) return;
    const byKind = new Map<string, typeof references>();
    for (const ref of references) {
      const parsed = this.resources.parseReference(ref.code);
      if (!parsed) {
        throw new BadRequestError(
          `${ref.label}, column "${ref.column.name}": ${ref.code} names no kind of item this Lore knows.`,
        );
      }
      byKind.set(parsed.kind, [...(byKind.get(parsed.kind) ?? []), ref]);
    }
    for (const [kind, refs] of byKind) {
      const resolve = this.resources.get(kind)?.resolveNumbers;
      if (!resolve) continue;
      const numbers = refs.map((ref) => Number(ref.code.slice(2)));
      const found = await resolve(projectId, [...new Set(numbers)]);
      const missing = refs.find((ref) => !found.has(Number(ref.code.slice(2))));
      if (missing) {
        throw new BadRequestError(
          `${missing.label}, column "${missing.column.name}": ${missing.code} does not exist in this project.`,
        );
      }
    }
  }

  public describeValue(raw: unknown): string {
    const text = JSON.stringify(raw) ?? String(raw);
    return text.length > 60 ? `${text.slice(0, 57)}...` : text;
  }

  public searchTextOf(
    columns: FolioColumn[],
    stored: Record<string, unknown>,
  ): string {
    return columns
      .map((column) =>
        this.codec.displayText(
          column,
          this.codec.read(column, stored?.[column.id]),
        ),
      )
      .filter((text) => text !== "")
      .join(" ")
      .toLowerCase();
  }

  public rowText(
    columns: FolioColumn[],
    stored: Record<string, unknown>,
  ): string {
    return columns
      .flatMap((column) => {
        const value = this.codec.read(column, stored?.[column.id]);
        if (value === null) return [];
        const text =
          this.codec.typeOf(column) === "checkbox"
            ? value
              ? "yes"
              : "no"
            : this.codec.displayText(column, value);
        return text ? [`${column.name}: ${text}`] : [];
      })
      .join(" · ");
  }
}
