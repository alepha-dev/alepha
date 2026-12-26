import type { ZType } from "alepha";

import type { PgSymbolKeys, PgSymbols } from "../constants/PG_SYMBOLS.ts";
import type { PgAttr } from "./pgAttr.ts";

/**
 * Write a Postgres attribute on a schema's definition, in place.
 *
 * Only for a schema whose definition nothing else holds: one just built, or a
 * `cloneSchema`. Off the public API because it changes what it is given: a schema
 * that came from a caller goes through `pgAttr`, which leaves it alone.
 */
export const tagSchema = <T extends ZType, Attr extends PgSymbolKeys>(
  type: T,
  attr: Attr,
  value?: PgSymbols[Attr],
): PgAttr<T, Attr> => {
  (type as any)._zod.def[attr] = value ?? {};
  return type as PgAttr<T, Attr>;
};

/**
 * Record a column's default value on a schema's definition, in place, where
 * `z.schema.defaultValue` reads it. Same condition as {@link tagSchema}.
 */
export const tagDefaultValue = <T extends ZType>(
  type: T,
  value: unknown,
): T => {
  (type as any)._zod.def[COLUMN_DEFAULT] = value;
  return type;
};

/**
 * Where `z.schema.defaultValue` reads the value `db.default()` gave a column.
 */
const COLUMN_DEFAULT = Symbol.for("Alepha.Postgres.DefaultValue");
