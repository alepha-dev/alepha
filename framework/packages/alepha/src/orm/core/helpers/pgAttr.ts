import type { ZObject, ZType } from "alepha";
import { AlephaError } from "alepha";

import type { PgSymbolKeys, PgSymbols } from "../constants/PG_SYMBOLS.ts";
import { tagSchema } from "./tagSchema.ts";

/**
 * Decorates a zod schema with a Postgres attribute.
 *
 * > It's just a fancy way to add Symbols to a field.
 *
 * The symbol goes on the schema's definition (`_zod.def`), not on the schema:
 * `.describe()`, `.meta()`, `.refine()`, `.min()` and the like each build a new
 * schema from that definition, and a symbol on the object stayed behind, so
 * `db.deletedAt().describe("...")` deleted rows for good.
 *
 * It returns a tagged copy and leaves `type` alone: a schema shared between
 * entities (`userIdSchema`) must not turn into a foreign key everywhere
 * because one entity wrapped it in `db.ref()`. The attributes `type` already
 * carries are copied onto the result.
 *
 * @example
 * ```ts
 * import { z } from "alepha";
 * import { PG_UPDATED_AT } from "../constants/PG_SYMBOLS";
 *
 * export const updatedAtSchema = pgAttr(
 *   z.datetime(), PG_UPDATED_AT,
 * );
 * ```
 */
export const pgAttr = <T extends ZType, Attr extends PgSymbolKeys>(
  type: T,
  attr: Attr,
  value?: PgSymbols[Attr],
): PgAttr<T, Attr> => {
  return tagSchema(cloneSchema(type), attr, value);
};

/**
 * A copy of a schema on a definition of its own, so a tag written on the copy
 * does not reach the original. The attributes the original carries, its
 * default value and its metadata are on the copy too.
 */
export const cloneSchema = <T extends ZType>(type: T): T => {
  const source = type as any;
  // By descriptor: an object's `shape` is a getter, resolved on first read.
  const def = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(source._zod.def),
  );
  // `parent` is what carries the metadata over, as a plain `clone()` does.
  return source.clone(def, { parent: true }) as T;
};

/**
 * The value of a Postgres attribute on a column schema, looking through the
 * wrappers that only change optionality: `optional`, `nullable`, `default`
 * and `readonly`. So `db.ref(x).optional()` and `db.ref(x.optional())` both
 * carry the reference.
 */
export const getAttr = <Attr extends PgSymbolKeys>(
  type: unknown,
  attr: Attr,
): PgSymbols[Attr] | undefined => {
  let current = type as any;
  while (current != null) {
    const def = current._zod?.def;
    if (!def) {
      return undefined;
    }
    if (attr in def) {
      return def[attr];
    }
    if (!TRANSPARENT_WRAPPERS.has(def.type)) {
      return undefined;
    }
    current = def.innerType;
  }
  return undefined;
};

/**
 * Whether a column schema carries a Postgres attribute (see {@link getAttr}).
 */
export const hasAttr = (type: unknown, attr: PgSymbolKeys): boolean =>
  getAttr(type, attr) !== undefined;

/**
 * Refuse a column whose Postgres attribute sits under a wrapper the readers
 * do not look through (`pipe`, `transform`, `catch`, ...): the attribute
 * would be dropped silently, and a foreign key or a primary key with it.
 */
export const assertAttrsReachable = (
  entityName: string,
  schema: ZObject,
): void => {
  for (const key of Object.keys(schema.shape)) {
    const hidden = findHiddenAttr(schema.shape[key], false);
    if (hidden) {
      throw new AlephaError(
        `Column '${entityName}.${key}' carries ${hidden.description} under a '${hidden.wrapper}' wrapper, where it is not read. ` +
          `Apply the db.* helper to the schema inside the wrapper, or move the wrapper inside the helper.`,
      );
    }
  }
};

/**
 * The first Postgres attribute found below an opaque wrapper, if any.
 */
const findHiddenAttr = (
  type: unknown,
  hidden: boolean,
  wrapper = "",
  depth = 0,
): { description: string; wrapper: string } | undefined => {
  const current = type as any;
  if (current == null || typeof current !== "object" || depth > 16) {
    return undefined;
  }
  const def = current._zod?.def;
  if (!def) {
    return undefined;
  }
  if (hidden) {
    const symbol = Object.getOwnPropertySymbols(def).find((it) =>
      it.description?.startsWith("Alepha.Postgres."),
    );
    if (symbol) {
      return { description: symbol.description!, wrapper };
    }
  }
  const opaque = !TRANSPARENT_WRAPPERS.has(def.type);
  const nextHidden = hidden || opaque;
  const nextWrapper = hidden ? wrapper : def.type;
  for (const inner of [def.innerType, def.in, def.out]) {
    if (inner) {
      const found = findHiddenAttr(inner, nextHidden, nextWrapper, depth + 1);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
};

/**
 * The zod wrappers {@link getAttr} looks through.
 */
const TRANSPARENT_WRAPPERS = new Set([
  "optional",
  "nullable",
  "default",
  "readonly",
]);

/**
 * Retrieves the fields of a schema that have a specific attribute.
 */
export const getAttrFields = (
  schema: ZObject,
  name: PgSymbolKeys,
): PgAttrField[] => {
  const fields: Array<PgAttrField> = [];

  for (const key of Object.keys(schema.shape)) {
    const value = schema.shape[key];
    const data = getAttr(value, name);
    if (data !== undefined) {
      fields.push({
        type: value as ZType,
        key: key,
        data,
      });
    }
  }

  return fields;
};

/**
 * Type representation.
 */
export type PgAttr<T extends ZType, TAttr extends PgSymbolKeys> = T & {
  [K in TAttr]: PgSymbols[K];
};

export interface PgAttrField {
  key: string;
  type: ZType;
  data: any;
  nested?: any[];
  one?: boolean;
}
