import { $inject, AlephaError } from "alepha";
import {
  DatabaseProvider,
  SqlExpressionProvider,
  sql,
  type SQLLike,
} from "alepha/orm";

/**
 * Lore's bounded native batches (#Q3899).
 *
 * - `batch` runs 1 to 100 statements through the framework's `atomicBatch`:
 *   together or not at all. There is no public SQL or callback workflow API,
 *   and no claim that a batch can undo an external send.
 */
export class LoreDatabase {
  protected readonly database = $inject(DatabaseProvider);
  protected readonly sqlx = $inject(SqlExpressionProvider);

  public timestamp(value: string): string | number {
    const millis = new Date(value).getTime();
    if (!Number.isFinite(millis))
      throw new AlephaError("Invalid batch timestamp");
    return this.database.dialect === "sqlite" ? millis : value;
  }

  public numberFields(
    payload: object,
    fields: Record<string, SQLLike>,
  ): SQLLike {
    let value = sql`${JSON.stringify(payload)}`;
    for (const [name, expression] of Object.entries(fields)) {
      if (!/^[A-Za-z0-9_]+$/.test(name))
        throw new AlephaError("Invalid computed source field");
      const query =
        typeof expression === "string"
          ? sql.raw(expression)
          : expression.getSQL();
      value = this.sqlx.jsonSet(value, ["fields", name], query);
    }
    return value;
  }

  public async batch(
    statements: SQLLike[],
  ): Promise<Array<Record<string, unknown>[]>> {
    if (!statements.length || statements.length > 100)
      throw new AlephaError("A native batch must contain 1 to 100 statements");
    try {
      // The 1 to 100 bound is Lore's own: one unit of work per batch.
      // `atomicBatch` itself takes any length.
      return await this.database.atomicBatch(statements);
    } catch {
      // Driver exceptions may contain bound values. The caller sees a safe
      // boundary failure; recovery reads durable rows directly.
      throw new AlephaError("Atomic batch failed");
    }
  }
}
