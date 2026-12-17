import { BoundParameters } from "@lore/core/api";
import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { ConflictError, NotFoundError } from "alepha/server";

import { type ModelPrice, modelPrices } from "../entities/modelPrices.ts";
import { type QuestUsage, questUsage } from "../entities/questUsage.ts";
import type { ModelPriceInput } from "../schemas/modelPriceInputSchema.ts";
import type { ModelPriceResource } from "../schemas/modelPriceResourceSchema.ts";
import type { QuestUsageCostKind } from "../schemas/questUsageCostKindSchema.ts";

/**
 * The instance's model price table (#E212, #Q5136), and the API-equivalent
 * cost it gives a usage entry that has tokens and no dollars of its own.
 *
 * - **At write time**: an entry is priced when it is written, and keeps the
 *   id of the row it was priced with (`priceRef`). A price changed later
 *   recomputes nothing already priced.
 * - **Never guessed**: the row is the one whose `model` is the entry's
 *   model exactly, else the one listing it in its `aliases`. No row, the
 *   entry stays `unknown`.
 * - **The one recomputation**: adding a row (or an alias to one) prices the
 *   entries still `unknown` for that model, so a new model's first days of
 *   work do not stay unknown for ever.
 */
export class ModelPriceService {
  /**
   * Maximum rows returned by {@link list}: bounds the admin table query so
   * `GET /api/admin/model-prices` never runs a full-table scan (#Q5520).
   */
  protected static readonly LIST_LIMIT = 500;

  protected readonly log = $logger();
  protected readonly rows = $repository(modelPrices);
  protected readonly usage = $repository(questUsage);
  protected readonly bound = $inject(BoundParameters);

  public async list(): Promise<ModelPriceResource[]> {
    const rows = await this.rows.findMany({
      orderBy: [{ column: "model", direction: "asc" }],
      limit: ModelPriceService.LIST_LIMIT,
    });
    return rows.map((row) => this.resourceOf(row));
  }

  /**
   * Adds a row, then prices the entries still unknown for its model.
   */
  public async create(input: ModelPriceInput): Promise<ModelPriceResource> {
    const values = this.valuesOf(input);
    await this.refuseTaken(values, undefined);
    const row = await this.rows.create(values);
    await this.priceUnknown(row);
    return this.resourceOf(row);
  }

  /**
   * Changes a row. What it already priced keeps its cost; an id it gains
   * prices the entries still unknown for that id.
   */
  public async update(
    id: string,
    input: ModelPriceInput,
  ): Promise<ModelPriceResource> {
    await this.get(id);
    const values = this.valuesOf(input);
    await this.refuseTaken(values, id);
    const row = await this.rows.updateById(id, {
      ...values,
      cacheReadPerMTok: values.cacheReadPerMTok ?? null,
      cacheWritePerMTok: values.cacheWritePerMTok ?? null,
      perRequest: values.perRequest ?? null,
    } as never);
    await this.priceUnknown(row);
    return this.resourceOf(row);
  }

  public async delete(id: string): Promise<void> {
    await this.get(id);
    await this.rows.deleteById(id);
  }

  /**
   * The cost of an entry's figures at the price of its model, or nothing
   * when it already has dollars, names no model, has no row, or has
   * nothing the row prices.
   */
  public async price(entry: PriceableUsage): Promise<PricedUsage | undefined> {
    if (entry.costUsd != null || entry.costKind !== "unknown") return undefined;
    if (!entry.model) return undefined;
    // Exact id first (unique index), then alias membership — both filtered on
    // a column and bounded to one row so pricing never trips full-table reads
    // (#Q5360).
    const row =
      (await this.rows.findOne({
        where: { model: { eq: entry.model } },
      })) ??
      (await this.rows.findOne({
        where: { aliases: { arrayContains: [entry.model] } },
      }));
    return row ? this.costOf(entry, row) : undefined;
  }

  /**
   * Resolves the price row for each distinct model id: exact `model` matches
   * in one batched `inArray` read, then alias membership for any remaining
   * unmatched ids (#Q5360, #Q5495).
   */
  public async findByModels(
    models: string[],
  ): Promise<Map<string, ModelPrice>> {
    const distinct = [...new Set(models.filter(Boolean))];
    const resolved = new Map<string, ModelPrice>();
    if (distinct.length === 0) return resolved;

    const exact = await this.bound.collect(distinct, (batch) =>
      this.rows.findMany({
        where: { model: { inArray: batch } },
      }),
    );
    for (const row of exact) {
      resolved.set(row.model, row);
    }

    const missing = distinct.filter((model) => !resolved.has(model));
    if (missing.length > 0) {
      const aliased = await this.bound.collect(missing, (batch) =>
        this.rows.findMany({
          where: {
            or: batch.map((model) => ({
              aliases: { arrayContains: [model] },
            })),
          },
        }),
      );
      for (const model of missing) {
        const match = this.rowFor(aliased, model);
        if (match) resolved.set(model, match);
      }
    }
    return resolved;
  }

  /**
   * The row for a model: its exact id first, then an alias.
   */
  public rowFor(rows: ModelPrice[], model: string): ModelPrice | undefined {
    return (
      rows.find((row) => row.model === model) ??
      rows.find((row) => (row.aliases ?? []).includes(model))
    );
  }

  /**
   * An entry's dollars at a row's price. Tokens the row has no cache price
   * for are priced as fresh input; requests only when the row has a price
   * per request. Nothing priced, nothing answered.
   */
  public costOf(
    entry: PriceableUsage,
    row: ModelPrice,
  ): PricedUsage | undefined {
    const input = entry.inputTokens ?? 0;
    const output = entry.outputTokens ?? 0;
    const read = entry.cacheReadTokens ?? 0;
    const write = entry.cacheWriteTokens ?? 0;
    const requests = entry.requests ?? 0;
    const tokens = input + output + read + write;
    const perRequest = row.perRequest ?? undefined;
    if (tokens === 0 && (requests === 0 || perRequest === undefined)) {
      return undefined;
    }
    const dollars =
      (input * row.inputPerMTok +
        output * row.outputPerMTok +
        read * (row.cacheReadPerMTok ?? row.inputPerMTok) +
        write * (row.cacheWritePerMTok ?? row.inputPerMTok)) /
        1_000_000 +
      requests * (perRequest ?? 0);
    return {
      costUsd: Math.round(dollars * 1_000_000) / 1_000_000,
      costKind: "api-equivalent",
      priceRef: row.id,
    };
  }

  /**
   * Prices the entries still unknown for a row's ids: the one
   * recomputation allowed. Best effort per entry.
   */
  public async priceUnknown(row: ModelPrice): Promise<number> {
    const ids = [row.model, ...(row.aliases ?? [])];
    const entries: QuestUsage[] = await this.bound.collect(ids, (batch) =>
      this.usage.findMany({
        where: {
          model: { inArray: batch },
          costKind: { eq: "unknown" },
          priceRef: { isNull: true },
        },
      }),
    );
    let priced = 0;
    for (const entry of entries) {
      const cost = this.costOf(entry as PriceableUsage, row);
      if (!cost) continue;
      await this.usage.updateById(entry.id, cost);
      priced++;
    }
    if (priced > 0) {
      this.log.info("Priced usage entries left unknown", {
        model: row.model,
        priced,
      });
    }
    return priced;
  }

  protected async get(id: string): Promise<ModelPrice> {
    const row = await this.rows.findOne({ where: { id: { eq: id } } });
    if (!row) throw new NotFoundError("No such model price.");
    return row;
  }

  protected valuesOf(input: ModelPriceInput) {
    const model = input.model.trim();
    const aliases = [
      ...new Set(
        (input.aliases ?? [])
          .map((it) => it.trim())
          .filter((it) => it && it !== model),
      ),
    ];
    return {
      model,
      aliases,
      inputPerMTok: input.inputPerMTok,
      outputPerMTok: input.outputPerMTok,
      ...(input.cacheReadPerMTok == null
        ? {}
        : { cacheReadPerMTok: input.cacheReadPerMTok }),
      ...(input.cacheWritePerMTok == null
        ? {}
        : { cacheWritePerMTok: input.cacheWritePerMTok }),
      ...(input.perRequest == null ? {} : { perRequest: input.perRequest }),
    };
  }

  /**
   * One id names one row: a model or alias another row already holds is
   * refused, or an entry could be priced two ways.
   */
  protected async refuseTaken(
    values: { model: string; aliases: string[] },
    self: string | undefined,
  ): Promise<void> {
    const ids = [values.model, ...values.aliases];
    const selfFilter = self ? { id: { ne: self } } : {};
    const [exact, aliased] = await Promise.all([
      this.bound.collect(ids, (batch) =>
        this.rows.findMany({
          where: {
            ...selfFilter,
            model: { inArray: batch },
          },
        }),
      ),
      this.bound.collect(ids, (batch) =>
        this.rows.findMany({
          where: {
            ...selfFilter,
            or: batch.map((id) => ({ aliases: { arrayContains: [id] } })),
          },
        }),
      ),
    ]);
    const others = [...exact, ...aliased];
    for (const id of ids) {
      const holder = this.rowFor(others, id);
      if (holder) {
        throw new ConflictError(
          `"${id}" is already priced by the row for ${holder.model}.`,
        );
      }
    }
  }

  protected resourceOf(row: ModelPrice): ModelPriceResource {
    return {
      id: row.id,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      model: row.model,
      aliases: row.aliases ?? [],
      inputPerMTok: row.inputPerMTok,
      outputPerMTok: row.outputPerMTok,
      ...(row.cacheReadPerMTok == null
        ? {}
        : { cacheReadPerMTok: row.cacheReadPerMTok }),
      ...(row.cacheWritePerMTok == null
        ? {}
        : { cacheWritePerMTok: row.cacheWritePerMTok }),
      ...(row.perRequest == null ? {} : { perRequest: row.perRequest }),
    };
  }
}

/**
 * What pricing reads of an entry.
 */
export interface PriceableUsage {
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  requests?: number | null;
  costUsd?: number | null;
  costKind: QuestUsageCostKind;
}

/**
 * What pricing writes on an entry.
 */
export interface PricedUsage {
  costUsd: number;
  costKind: "api-equivalent";
  priceRef: string;
}
