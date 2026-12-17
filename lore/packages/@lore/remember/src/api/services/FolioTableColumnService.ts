import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { $repository, DatabaseProvider } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type FolioColumn, folioColumns } from "../entities/folioColumns.ts";
import { folioRows } from "../entities/folioRows.ts";
import type { FolioColumnInputOptions } from "../schemas/folioColumnInputOptionsSchema.ts";
import type { FolioColumnOperation } from "../schemas/folioColumnOperationSchema.ts";
import type { FolioColumnResource } from "../schemas/folioColumnResourceSchema.ts";
import type { FolioColumnType } from "../schemas/folioColumnTypeSchema.ts";
import { FolioCellCodec } from "./FolioCellCodec.ts";
import {
  FolioTableCellService,
  type FolioTableTarget,
} from "./FolioTableCellService.ts";

/**
 * Layer 1 domain service for table folio column DDL and search reindexing.
 */
export class FolioTableColumnService {
  protected readonly columns = $repository(folioColumns);
  protected readonly rows = $repository(folioRows);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly codec = $inject(FolioCellCodec);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly cells = $inject(FolioTableCellService);

  public async writeApplyColumnOperations(
    folio: FolioTableTarget,
    operations: FolioColumnOperation[],
  ): Promise<FolioColumnResource[]> {
    this.cells.assertTable(folio);
    return await this.database.transactional(async () => {
      let columns = await this.cells.columnsOf(folio.id);
      let reindex = false;
      for (const [index, operation] of operations.entries()) {
        const label = `Column operation ${index + 1} (${operation.op})`;
        try {
          switch (operation.op) {
            case "add":
              columns = await this.addColumn(folio.id, columns, operation);
              break;
            case "rename":
              columns = await this.renameColumn(
                columns,
                this.cells.resolveColumn(columns, operation.column),
                operation.name,
              );
              break;
            case "retype":
              columns = await this.retypeColumn(
                columns,
                this.cells.resolveColumn(columns, operation.column),
                operation.type,
                operation.options,
              );
              reindex = true;
              break;
            case "move":
              columns = await this.moveColumn(
                columns,
                this.cells.resolveColumn(columns, operation.column),
                operation.position,
              );
              break;
            case "remove": {
              const column = this.cells.resolveColumn(
                columns,
                operation.column,
              );
              await this.columns.deleteById(column.id);
              columns = columns.filter((it) => it.id !== column.id);
              reindex = true;
              break;
            }
            case "setOptions":
              columns = await this.setColumnOptions(
                columns,
                this.cells.resolveColumn(columns, operation.column),
                operation.options,
              );
              reindex = true;
              break;
          }
        } catch (error) {
          if (error instanceof BadRequestError && operations.length > 1) {
            throw new BadRequestError(`${label}: ${error.message}`);
          }
          throw error;
        }
      }
      if (reindex) await this.reindex(folio.id, columns);
      return columns.map((column) => this.cells.columnResource(column));
    });
  }

  public async cellsLostByRetype(
    folio: FolioTableTarget,
    columnRef: string,
    type: FolioColumnType,
    options?: FolioColumnInputOptions,
  ): Promise<number> {
    this.cells.assertTable(folio);
    const [columns, rows] = await Promise.all([
      this.cells.columnsOf(folio.id),
      this.rows.findMany({
        where: { folioId: { eq: folio.id } },
        orderBy: [{ column: "position", direction: "asc" }],
      }),
    ]);
    const column = this.cells.resolveColumn(columns, columnRef);
    const next = {
      type,
      options: this.normalizeOptions(
        type,
        options,
        this.codec.optionsOf(column),
      ),
    };
    return rows.filter(
      (row) =>
        this.codec.read(column, row.cells[column.id]) !== null &&
        this.codec.read(next, row.cells[column.id]) === null,
    ).length;
  }

  public defaultColumns(
    type: string,
  ): Array<{ name: string; type: FolioColumnType }> {
    return type === "calendar"
      ? [
          { name: "Title", type: "text" },
          { name: "Date", type: "date" },
        ]
      : [{ name: "Name", type: "text" }];
  }

  protected async addColumn(
    folioId: string,
    columns: FolioColumn[],
    input: {
      name: string;
      type: FolioColumnType;
      options?: FolioColumnInputOptions;
      position?: number;
    },
  ): Promise<FolioColumn[]> {
    if (columns.length >= FolioTableCellService.MAX_COLUMNS) {
      throw new BadRequestError(
        `A table holds at most ${FolioTableCellService.MAX_COLUMNS} columns, and this one has ${columns.length}.`,
      );
    }
    const name = this.checkName(columns, input.name);
    const created = await this.columns.create({
      folioId,
      position: columns.length,
      name,
      lowerName: name.toLowerCase(),
      type: input.type,
      options: this.normalizeOptions(input.type, input.options),
    });
    const next = [...columns, created];
    return input.position === undefined || input.position >= columns.length
      ? next
      : this.moveColumn(next, created, input.position);
  }

  protected async renameColumn(
    columns: FolioColumn[],
    column: FolioColumn,
    name: string,
  ): Promise<FolioColumn[]> {
    const checked = this.checkName(
      columns.filter((it) => it.id !== column.id),
      name,
    );
    const updated = await this.columns.updateById(column.id, {
      name: checked,
      lowerName: checked.toLowerCase(),
    });
    return columns.map((it) => (it.id === column.id ? updated : it));
  }

  protected async retypeColumn(
    columns: FolioColumn[],
    column: FolioColumn,
    type: FolioColumnType,
    options?: FolioColumnInputOptions,
  ): Promise<FolioColumn[]> {
    const updated = await this.columns.updateById(column.id, {
      type,
      options: this.normalizeOptions(
        type,
        options,
        this.codec.optionsOf(column),
      ),
    });
    return columns.map((it) => (it.id === column.id ? updated : it));
  }

  protected async setColumnOptions(
    columns: FolioColumn[],
    column: FolioColumn,
    options: FolioColumnInputOptions,
  ): Promise<FolioColumn[]> {
    const type = this.codec.typeOf(column);
    const updated = await this.columns.updateById(column.id, {
      options: this.normalizeOptions(
        type,
        options,
        this.codec.optionsOf(column),
      ),
    });
    return columns.map((it) => (it.id === column.id ? updated : it));
  }

  protected async moveColumn(
    columns: FolioColumn[],
    column: FolioColumn,
    position: number,
  ): Promise<FolioColumn[]> {
    const rest = columns.filter((it) => it.id !== column.id);
    const at = Math.max(0, Math.min(position, rest.length));
    const ordered = [...rest.slice(0, at), column, ...rest.slice(at)];
    const moved = ordered.filter((it, index) => it.position !== index);
    if (moved.length > 0) {
      await this.database.transactional(async () => {
        for (const it of moved) {
          await this.columns.updateById(it.id, {
            position: ordered.indexOf(it),
          });
        }
      });
    }
    return ordered.map((it, index) => ({ ...it, position: index }));
  }

  protected checkName(others: FolioColumn[], raw: string): string {
    const name = raw.trim();
    if (name.length < 1 || name.length > 80) {
      throw new BadRequestError(
        `A column name is 1 to 80 characters (got ${name.length}).`,
      );
    }
    const lower = name.toLowerCase();
    if (others.some((it) => it.lowerName === lower)) {
      throw new BadRequestError(
        `This table already has a column named "${name}".`,
      );
    }
    return name;
  }

  protected normalizeOptions(
    type: FolioColumnType,
    input: FolioColumnInputOptions | undefined,
    previous: {
      choices?: Array<{ id: string; label: string }>;
      withTime?: boolean;
    } = {},
  ): Record<string, unknown> {
    if (type === "date") {
      const withTime = input?.withTime ?? previous.withTime ?? false;
      return withTime ? { withTime: true } : {};
    }
    if (type !== "select") return {};
    const source = input?.choices ?? previous.choices ?? [];
    if (source.length > FolioTableCellService.MAX_CHOICES) {
      throw new BadRequestError(
        `A select holds at most ${FolioTableCellService.MAX_CHOICES} options (got ${source.length}).`,
      );
    }
    const seen = new Set<string>();
    const choices = source.map((entry) => {
      const label = (typeof entry === "string" ? entry : entry.label).trim();
      if (
        label.length < 1 ||
        label.length > FolioTableCellService.MAX_CHOICE_LABEL
      ) {
        throw new BadRequestError(
          `An option label is 1 to ${FolioTableCellService.MAX_CHOICE_LABEL} characters (got ${label.length}).`,
        );
      }
      const lower = label.toLowerCase();
      if (seen.has(lower)) {
        throw new BadRequestError(`The option "${label}" is listed twice.`);
      }
      seen.add(lower);
      const given = typeof entry === "string" ? undefined : entry.id;
      const kept = (previous.choices ?? []).find(
        (choice) => choice.label.toLowerCase() === lower,
      )?.id;
      return { id: given ?? kept ?? this.crypto.randomUUID(), label };
    });
    return { choices };
  }

  protected async reindex(
    folioId: string,
    columns: FolioColumn[],
  ): Promise<void> {
    const rows = await this.rows.findMany({
      where: { folioId: { eq: folioId } },
      columns: ["id", "cells", "searchText", "bytes"],
    });
    const updates = rows.flatMap((row) => {
      const text = this.cells.searchTextOf(columns, row.cells ?? {});
      const bytes = this.cells.bytesOf(
        this.cells.liveCells(columns, row.cells ?? {}),
      );
      return text === row.searchText && bytes === row.bytes
        ? []
        : [{ id: row.id, searchText: text, bytes }];
    });
    if (updates.length === 0) return;
    await this.database.transactional(async () => {
      for (const update of updates) {
        await this.rows.updateById(
          update.id,
          { searchText: update.searchText, bytes: update.bytes },
          { touch: false, version: false },
        );
      }
    });
  }
}
