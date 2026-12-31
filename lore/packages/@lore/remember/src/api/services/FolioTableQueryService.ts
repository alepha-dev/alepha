import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type FolioColumn, folioColumns } from "../entities/folioColumns.ts";
import { type FolioRowRecord, folioRows } from "../entities/folioRows.ts";
import { folios } from "../entities/folios.ts";
import { folioViews } from "../entities/folioViews.ts";
import type { FolioCellValue } from "../schemas/folioCellValueSchema.ts";
import type { FolioRowFilter } from "../schemas/folioRowFilterSchema.ts";
import type { FolioTableRow } from "../schemas/folioRowResourceSchema.ts";
import type { FolioTableView } from "../schemas/folioTableViewSchema.ts";
import { FolioCellCodec } from "./FolioCellCodec.ts";
import { FolioSearchTerms } from "./FolioSearchTerms.ts";
import {
  type FolioRowQuery,
  FolioTableCellService,
  type FolioTableTarget,
} from "./FolioTableCellService.ts";

/**
 * Layer 1 domain service for table folio querying, filtering, search, and views.
 */
export class FolioTableQueryService {
  protected readonly columns = $repository(folioColumns);
  protected readonly rows = $repository(folioRows);
  protected readonly folios = $repository(folios);
  protected readonly views = $repository(folioViews);
  protected readonly codec = $inject(FolioCellCodec);
  protected readonly searchTerms = $inject(FolioSearchTerms);
  protected readonly cells = $inject(FolioTableCellService);

  public async listRows(
    folio: FolioTableTarget,
    query: FolioRowQuery = {},
  ): Promise<{
    columns: FolioColumn[];
    rows: FolioTableRow[];
    total: number;
  }> {
    this.cells.assertTable(folio);
    const [columns, stored] = await Promise.all([
      this.cells.columnsOf(folio.id),
      this.rows.findMany({
        where: { folioId: { eq: folio.id } },
        orderBy: [{ column: "position", direction: "asc" }],
      }),
    ]);
    let rows = stored.map((row) => this.cells.rowResource(columns, row));

    for (const filter of query.where ?? []) {
      const column = this.cells.resolveColumn(columns, filter.column);
      rows = rows.filter((row) =>
        this.matches(column, row.cells[column.id] ?? null, filter),
      );
    }

    if (query.sort) {
      const column = this.cells.resolveColumn(columns, query.sort.column);
      const flip = query.sort.direction === "desc" ? -1 : 1;
      rows = [...rows].sort((a, b) => {
        const left = a.cells[column.id] ?? null;
        const right = b.cells[column.id] ?? null;
        if (left === null && right === null) return a.position - b.position;
        if (left === null) return 1;
        if (right === null) return -1;
        return (
          flip * this.codec.compare(column, left, right) ||
          a.position - b.position
        );
      });
    }

    const total = rows.length;
    const offset = query.offset ?? 0;
    const limit = query.limit ?? FolioTableCellService.MAX_ROWS;
    return { columns, rows: rows.slice(offset, offset + limit), total };
  }
  /**
   * The first matching row of each table of these projects, for at most
   * `limit` tables per project, in three statements however many projects.
   */
  public async searchRows(
    projectIds: readonly number[],
    needle: string,
    limit = 50,
  ): Promise<FolioRowHit[]> {
    const text = this.searchTerms.textConditions(needle);
    if (text.length === 0 || projectIds.length === 0) return [];
    const projectOf = new Map(
      (
        await this.folios.findMany({
          where: {
            projectId: { inArray: [...projectIds] },
            type: { inArray: ["table", "calendar"] },
            protected: { eq: false },
          },
          columns: ["id", "projectId"],
        })
      ).map((row) => [row.id, row.projectId]),
    );
    if (projectOf.size === 0) return [];
    const matched = await this.rows.findMany({
      where: {
        folioId: { inArray: [...projectOf.keys()] },
        and: text,
      },
      orderBy: [{ column: "position", direction: "asc" }],
    });
    const first = new Map<string, FolioRowRecord>();
    for (const row of matched) {
      if (!first.has(row.folioId)) first.set(row.folioId, row);
    }
    const taken = new Map<number, number>();
    const hits = [...first.values()].filter((row) => {
      const projectId = projectOf.get(row.folioId)!;
      const count = taken.get(projectId) ?? 0;
      taken.set(projectId, count + 1);
      return count < limit;
    });
    if (hits.length === 0) return [];
    const columns = await this.columns.findMany({
      where: { folioId: { inArray: hits.map((row) => row.folioId) } },
      orderBy: [{ column: "position", direction: "asc" }],
    });
    return hits.map((row) => {
      const own = columns.filter((column) => column.folioId === row.folioId);
      return {
        projectId: projectOf.get(row.folioId)!,
        folioId: row.folioId,
        number: row.number,
        text: this.cells.rowText(own, row.cells),
      };
    });
  }

  public async viewOf(
    folio: { id: string; type: string },
    columns?: FolioColumn[],
  ): Promise<FolioTableView> {
    const [stored, all] = await Promise.all([
      this.views.findOne({ where: { folioId: { eq: folio.id } } }),
      columns ? Promise.resolve(columns) : this.cells.columnsOf(folio.id),
    ]);
    return this.resolveView(folio.type, all, stored ?? undefined);
  }

  public resolveView(
    folioType: string,
    columns: FolioColumn[],
    stored?: { dateColumnId?: string; titleColumnId?: string },
  ): FolioTableView {
    const dates = columns.filter((c) => this.codec.typeOf(c) === "date");
    const date = dates.find((c) => c.id === stored?.dateColumnId) ?? dates[0];
    const title =
      columns.find((c) => c.id === stored?.titleColumnId) ??
      columns.find((c) => this.codec.typeOf(c) === "text") ??
      columns[0];
    return {
      kind: date && folioType === "calendar" ? "calendar" : "grid",
      ...(date ? { dateColumnId: date.id } : {}),
      ...(title ? { titleColumnId: title.id } : {}),
    };
  }

  public async tablesOf(
    targetFolios: Array<{ id: string; type: string }>,
  ): Promise<
    Map<
      string,
      { columns: FolioColumn[]; rows: FolioTableRow[]; view: FolioTableView }
    >
  > {
    const ids = [...new Set(targetFolios.map((folio) => folio.id))];
    const out = new Map<
      string,
      { columns: FolioColumn[]; rows: FolioTableRow[]; view: FolioTableView }
    >();
    if (ids.length === 0) return out;
    const [columns, rows, views] = await Promise.all([
      this.columns.findMany({
        where: { folioId: { inArray: ids } },
        orderBy: [{ column: "position", direction: "asc" }],
      }),
      this.rows.findMany({
        where: { folioId: { inArray: ids } },
        orderBy: [{ column: "position", direction: "asc" }],
      }),
      this.views.findMany({ where: { folioId: { inArray: ids } } }),
    ]);
    for (const id of ids) {
      const own = columns.filter((column) => column.folioId === id);
      out.set(id, {
        columns: own,
        rows: rows
          .filter((row) => row.folioId === id)
          .map((row) => this.cells.rowResource(own, row)),
        view: this.resolveView(
          targetFolios.find((folio) => folio.id === id)?.type ?? "table",
          own,
          views.find((view) => view.folioId === id),
        ),
      });
    }
    return out;
  }

  public async setView(
    folio: FolioTableTarget,
    input: {
      dateColumnId?: string;
      titleColumnId?: string;
    },
  ): Promise<FolioTableView> {
    this.cells.assertTable(folio);
    const columns = await this.cells.columnsOf(folio.id);
    for (const ref of [input.dateColumnId, input.titleColumnId]) {
      if (ref !== undefined) this.cells.resolveColumn(columns, ref);
    }
    if (
      input.dateColumnId !== undefined &&
      this.codec.typeOf(
        this.cells.resolveColumn(columns, input.dateColumnId),
      ) !== "date"
    ) {
      throw new BadRequestError("A calendar reads a date column.");
    }
    const data = {
      kind: folio.type === "calendar" ? "calendar" : "grid",
      dateColumnId: input.dateColumnId
        ? this.cells.resolveColumn(columns, input.dateColumnId).id
        : undefined,
      titleColumnId: input.titleColumnId
        ? this.cells.resolveColumn(columns, input.titleColumnId).id
        : undefined,
    };
    // One statement on the unique `folioId` (#Q6422).
    await this.views.upsert(
      { folioId: folio.id, ...data },
      { target: ["folioId"], set: data },
    );
    return this.resolveView(folio.type, columns, data);
  }

  protected matches(
    column: FolioColumn,
    value: FolioCellValue,
    filter: FolioRowFilter,
  ): boolean {
    if (filter.isEmpty !== undefined) {
      if ((value === null) !== filter.isEmpty) return false;
    }
    if (filter.equals !== undefined) {
      const wanted = this.codec.read(column, filter.equals);
      if (value === null || wanted === null) return false;
      if (this.codec.typeOf(column) === "text") {
        if (String(value).toLowerCase() !== String(wanted).toLowerCase()) {
          return false;
        }
      } else if (value !== wanted) {
        return false;
      }
    }
    if (filter.contains !== undefined) {
      const text = this.codec.displayText(column, value).toLowerCase();
      if (!text.includes(filter.contains.toLowerCase())) return false;
    }
    if (filter.from !== undefined || filter.to !== undefined) {
      if (value === null) return false;
      if (
        filter.from !== undefined &&
        this.rangeCompare(column, value, filter.from) < 0
      ) {
        return false;
      }
      if (
        filter.to !== undefined &&
        this.rangeCompare(column, value, filter.to) > 0
      ) {
        return false;
      }
    }
    return true;
  }

  protected rangeCompare(
    column: FolioColumn,
    value: FolioCellValue,
    bound: string | number,
  ): number {
    if (this.codec.typeOf(column) === "number") {
      return Number(value) - Number(bound);
    }
    const left = String(value);
    const right = String(bound).trim();
    const byDay = left.length === 10 || right.length === 10;
    const a = byDay ? left.slice(0, 10) : left;
    const b = byDay
      ? right.slice(0, 10)
      : (() => {
          const at = new Date(right);
          return Number.isNaN(at.getTime()) ? right : at.toISOString();
        })();
    return a < b ? -1 : a > b ? 1 : 0;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * A table folio found by one of its rows.
 */
export interface FolioRowHit {
  projectId: number;
  folioId: string;
  number: number;
  text: string;
}
