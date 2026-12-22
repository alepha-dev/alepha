import { BotSignatures } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { type FolioRowRecord, folioRows } from "../entities/folioRows.ts";
import type { FolioTableRow } from "../schemas/folioRowResourceSchema.ts";
import { FolioCellCodec } from "./FolioCellCodec.ts";
import {
  type FolioRowInput,
  FolioTableCellService,
  type FolioTableTarget,
} from "./FolioTableCellService.ts";

/**
 * Layer 1 domain service for table folio row CRUD and fractional positioning.
 */
export class FolioTableRowService {
  public readonly rows = $repository(folioRows);
  protected readonly codec = $inject(FolioCellCodec);
  protected readonly cells = $inject(FolioTableCellService);
  protected readonly signatures = $inject(BotSignatures);

  public async rowCount(folioId: string): Promise<number> {
    return this.rows.count({ folioId: { eq: folioId } });
  }

  public async allRows(folioId: string): Promise<FolioRowRecord[]> {
    return this.rows.findMany({
      where: { folioId: { eq: folioId } },
      orderBy: [{ column: "position", direction: "asc" }],
    });
  }

  public async findRow(
    folioId: string,
    number: number,
  ): Promise<FolioRowRecord> {
    const row = await this.rows.findOne({
      where: { folioId: { eq: folioId }, number: { eq: number } },
    });
    if (!row) throw new NotFoundError(`No row ${number} in this table.`);
    return row;
  }

  public checkBatch(count: number, verb: string): void {
    if (count < 1 || count > FolioTableCellService.MAX_BATCH) {
      throw new BadRequestError(
        `Rows ${verb} 1 to ${FolioTableCellService.MAX_BATCH} at a time (got ${count}).`,
      );
    }
  }

  public async writeAddRows(
    folio: FolioTableTarget,
    inputs: FolioRowInput[],
    userId?: string,
  ): Promise<FolioTableRow[]> {
    this.cells.assertTable(folio);
    this.checkBatch(inputs.length, "add");
    const afters = [
      ...new Set(
        inputs.flatMap((input) =>
          input.after === undefined ? [] : [input.after],
        ),
      ),
    ];
    const [columns, count, last, anchors] = await Promise.all([
      this.cells.columnsOf(folio.id),
      this.rowCount(folio.id),
      this.rows.findMany({
        where: { folioId: { eq: folio.id } },
        columns: ["position"],
        orderBy: [{ column: "position", direction: "desc" }],
        limit: 1,
      }),
      afters.length === 0
        ? []
        : this.rows.findMany({
            where: {
              folioId: { eq: folio.id },
              number: { inArray: afters },
            },
            columns: ["number", "position"],
          }),
    ]);
    if (count + inputs.length > FolioTableCellService.MAX_ROWS) {
      throw new BadRequestError(
        `A table holds at most ${FolioTableCellService.MAX_ROWS} rows: this one has ${count}, and ${inputs.length} more would make ${count + inputs.length}.`,
      );
    }

    const prepared = await this.cells.prepareCells(
      folio,
      columns,
      inputs.map((input, index) => ({
        label: `Row ${index + 1} of the batch`,
        cells: input.cells,
      })),
    );
    const sizes = prepared.map((cells) => this.cells.bytesOf(cells));
    await this.cells.assertBudget(
      folio.id,
      sizes.reduce((sum, size) => sum + size, 0),
    );

    const missing = afters.find(
      (after) => !anchors.some((row) => row.number === after),
    );
    if (missing !== undefined) {
      throw new NotFoundError(`No row ${missing} in this table.`);
    }

    const nexts = await this.nextPositions(folio.id, anchors);
    const slots = new Map<number, number>();
    let bottom = last[0]?.position ?? 0;
    const positions = inputs.map((input) => {
      if (input.after === undefined) {
        bottom += 1;
        return bottom;
      }
      const anchor = anchors.find((row) => row.number === input.after)!;
      const from = slots.get(input.after) ?? anchor.position;
      const to = nexts.get(anchor.position) ?? anchor.position + 1;
      const position = (from + to) / 2;
      slots.set(input.after, position);
      return position;
    });

    const numbers = await this.cells.folioRowNumber.nextMany(
      inputs.length,
      folio.id,
    );
    const bot = await this.signatures.current();
    const created = await this.rows.createMany(
      prepared.map((cells, index) => ({
        folioId: folio.id,
        number: numbers[index],
        position: positions[index],
        cells,
        searchText: this.cells.searchTextOf(columns, cells),
        bytes: sizes[index],
        updatedByUserId: userId,
        ...(bot ? { updatedByBot: bot } : {}),
      })),
    );
    created.sort((a, b) => a.number - b.number);
    return created.map((row) => this.cells.rowResource(columns, row));
  }

  protected async nextPositions(
    folioId: string,
    anchors: Array<{ position: number }>,
  ): Promise<Map<number, number | undefined>> {
    const positions = [...new Set(anchors.map((row) => row.position))].sort(
      (a, b) => a - b,
    );
    const nextAfter = (position: number) =>
      this.rows.findMany({
        where: { folioId: { eq: folioId }, position: { gt: position } },
        columns: ["position"],
        orderBy: [{ column: "position", direction: "asc" }],
        limit: 1,
      });
    const nexts = new Map<number, number | undefined>();
    if (positions.length <= FolioTableCellService.NEXT_READS) {
      const found = await Promise.all(positions.map(nextAfter));
      positions.forEach((position, index) => {
        nexts.set(position, found[index][0]?.position);
      });
      return nexts;
    }
    const first = positions[0];
    const last = positions[positions.length - 1];
    const [between, after] = await Promise.all([
      this.rows.findMany({
        where: {
          folioId: { eq: folioId },
          position: { gt: first, lte: last },
        },
        columns: ["position"],
        orderBy: [{ column: "position", direction: "asc" }],
      }),
      nextAfter(last),
    ]);
    const following = [...between, ...after].map((row) => row.position);
    for (const position of positions) {
      nexts.set(
        position,
        following.find((it) => it > position),
      );
    }
    return nexts;
  }

  public async writeUpdateRow(
    folio: FolioTableTarget,
    number: number,
    cells: Record<string, unknown>,
    opts: { version?: number; userId?: string } = {},
  ): Promise<{ row: FolioTableRow; replaced: string[] }> {
    this.cells.assertTable(folio);
    const columns = await this.cells.columnsOf(folio.id);
    const [prepared] = await this.cells.prepareCells(
      folio,
      columns,
      [{ label: `Row ${number}`, cells }],
      true,
    );
    const bot = await this.signatures.current();
    for (let attempt = 0; ; attempt += 1) {
      const row = await this.findRow(folio.id, number);
      if (opts.version !== undefined && opts.version !== row.version) {
        throw new ConflictError(
          `Row ${number} changed since it was read (version ${row.version}, not ${opts.version}): re-read it before writing.`,
        );
      }
      const next = this.cells.liveCells(columns, row.cells);
      const replaced: string[] = [];
      for (const [columnId, value] of Object.entries(prepared)) {
        const column = columns.find((it) => it.id === columnId)!;
        if (this.codec.read(column, row.cells[columnId]) !== null) {
          replaced.push(column.name);
        }
        if (value === null) delete next[columnId];
        else next[columnId] = value;
      }
      const bytes = this.cells.bytesOf(next);
      if (bytes > row.bytes)
        await this.cells.assertBudget(folio.id, bytes - row.bytes);
      const updated: FolioRowRecord = {
        ...row,
        cells: next,
        searchText: this.cells.searchTextOf(columns, next),
        bytes,
        updatedByUserId: opts.userId ?? row.updatedByUserId,
        // `save` clears an absent one: a member's edit is theirs alone.
        updatedByBot: opts.userId ? bot : row.updatedByBot,
      };
      try {
        await this.rows.save(updated);
        return { row: this.cells.rowResource(columns, updated), replaced };
      } catch (error) {
        if (
          opts.version === undefined &&
          attempt === 0 &&
          (error as { status?: number }).status === 409
        ) {
          continue;
        }
        if ((error as { status?: number }).status === 409) {
          throw new ConflictError(
            `Row ${number} changed while it was being written: re-read it before writing.`,
          );
        }
        throw error;
      }
    }
  }

  public async writeMoveRow(
    folio: FolioTableTarget,
    number: number,
    to: { before?: number; after?: number },
    userId?: string,
  ): Promise<FolioTableRow> {
    this.cells.assertTable(folio);
    if ((to.before === undefined) === (to.after === undefined)) {
      throw new BadRequestError("Move a row either before or after another.");
    }
    const [columns, ordered] = await Promise.all([
      this.cells.columnsOf(folio.id),
      this.rows.findMany({
        where: { folioId: { eq: folio.id } },
        columns: ["id", "number", "position"],
        orderBy: [{ column: "position", direction: "asc" }],
      }),
    ]);
    const others = (
      ordered as Array<{ number: number; position: number }>
    ).filter((row) => row.number !== number);
    const anchorNumber = (to.before ?? to.after)!;
    const index = others.findIndex((row) => row.number === anchorNumber);
    if (index < 0) {
      throw new NotFoundError(`No row ${anchorNumber} in this table.`);
    }
    const anchor = others[index];
    const position =
      to.before !== undefined
        ? (anchor.position +
            (others[index - 1]?.position ?? anchor.position - 1)) /
          2
        : (anchor.position +
            (others[index + 1]?.position ?? anchor.position + 1)) /
          2;
    const row = await this.findRow(folio.id, number);
    const bot = await this.signatures.current();
    const updated = await this.rows.updateById(row.id, {
      position,
      ...(userId
        ? { updatedByUserId: userId, updatedByBot: (bot ?? null) as never }
        : {}),
    });
    return this.cells.rowResource(columns, updated);
  }

  public async writeDeleteRows(
    folio: FolioTableTarget,
    numbers: number[],
  ): Promise<number[]> {
    this.cells.assertTable(folio);
    this.checkBatch(numbers.length, "delete");
    const found = await this.rows.findMany({
      where: {
        folioId: { eq: folio.id },
        number: { inArray: [...new Set(numbers)] },
      },
      columns: ["id", "number"],
    });
    if (found.length === 0) return [];
    await this.rows.deleteMany({
      id: { inArray: found.map((row) => row.id) },
    });
    return found.map((row) => row.number).sort((a, b) => a - b);
  }
}
