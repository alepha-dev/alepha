import type { ZObject } from "alepha";
import { getTableName, SQL, sql } from "drizzle-orm";
import type { PgSelectBase, PgTableWithColumns } from "drizzle-orm/pg-core";
import { isSQLWrapper } from "drizzle-orm/sql/sql";

import type { PgRelationMap } from "../interfaces/PgQuery.ts";
import { EntityPrimitive } from "../primitives/$entity.ts";
import type { DatabaseProvider } from "../providers/drivers/DatabaseProvider.ts";
import type { PgJoin } from "./QueryManager.ts";

export class PgRelationManager {
  /**
   * Recursively build joins for the query builder based on the relations map
   */
  public buildJoins(
    provider: DatabaseProvider,
    // rc.4 added a required 4th type param (TSelectMode) to PgSelectBase.
    builder: PgSelectBase<any, any, any, any>,
    joins: Array<PgJoin>,
    withRelations: PgRelationMap<ZObject>,
    table: PgTableWithColumns<any>,
    parentKey?: string,
  ) {
    for (const [key, join] of Object.entries(withRelations)) {
      const from = provider.table(join.join as EntityPrimitive);
      const on = isSQLWrapper(join.on)
        ? this.resolveColumns(provider, join.on as SQL)
        : sql`${table[(join.on as readonly [string, { name: string }])[0]]} = ${from[(join.on as readonly [string, { name: string }])[1].name]}`;

      if (join.type === "right") {
        builder.rightJoin(from, on);
      } else if (join.type === "inner") {
        builder.innerJoin(from, on);
      } else {
        builder.leftJoin(from, on);
      }

      joins.push({
        key,
        table: getTableName(from),
        schema: join.join.schema,
        col: (name: string) => from[name],
        parent: parentKey,
      });

      if (join.with) {
        this.buildJoins(
          provider,
          builder,
          joins,
          join.with,
          from,
          parentKey ? `${parentKey}.${key}` : key,
        );
      }
    }
  }

  /**
   * Replace every `entity.cols.x` inside a raw join condition with the
   * table's column. Left as is, drizzle binds the `{ name, entity }` object
   * as a parameter, so `${users.cols.id} = ${profiles.cols.userId}` compares
   * two serialized objects instead of two columns.
   */
  protected resolveColumns(provider: DatabaseProvider, expression: SQL): SQL {
    return new SQL(
      expression.queryChunks.map((chunk) => {
        if (chunk instanceof SQL) {
          return this.resolveColumns(provider, chunk);
        }
        const ref = chunk as { entity?: unknown; name?: unknown };
        if (
          ref.entity instanceof EntityPrimitive &&
          typeof ref.name === "string"
        ) {
          return provider.table(ref.entity)[ref.name];
        }
        return chunk;
      }),
    );
  }

  /**
   * Map a row with its joined relations based on the joins definition
   */
  public mapRowWithJoins(
    record: Record<string, unknown>,
    row: Record<string, unknown>,
    schema: ZObject,
    joins: PgJoin[],
    parentKey?: string,
  ) {
    for (const join of joins) {
      if (join.parent === parentKey) {
        const joinedData = row[join.table];
        // Set to undefined if all values in the joined table are null (left join with no match)
        if (this.isAllNull(joinedData)) {
          record[join.key] = undefined;
        } else {
          record[join.key] = joinedData;
          // Only process nested joins if the parent join has data
          this.mapRowWithJoins(
            record[join.key] as Record<string, unknown>,
            row,
            schema, // Don't need to pass modified schema, just for recursion
            joins,
            parentKey ? `${parentKey}.${join.key}` : join.key,
          );
        }
      }
    }
    return record;
  }

  /**
   * Check if all values in an object are null (indicates a left join with no match)
   */
  protected isAllNull(obj: unknown): boolean {
    if (obj === null || obj === undefined) return true;
    if (typeof obj !== "object") return false;
    return Object.values(obj).every((val) => val === null);
  }
}
