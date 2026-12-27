import {
  $inject,
  Alepha,
  AlephaError,
  type PageQuery,
  type ZObject,
  type ZType,
  z,
} from "alepha";
import {
  and,
  arrayContained,
  arrayContains,
  arrayOverlaps,
  between,
  eq,
  exists,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  isSQLWrapper,
  like,
  lt,
  lte,
  ne,
  not,
  notBetween,
  notExists,
  notIlike,
  notInArray,
  notLike,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import type {
  PgQueryWhere,
  PgQueryWhereOrSQL,
} from "../interfaces/PgQueryWhere.ts";

export class QueryManager {
  /**
   * Lists larger than this switch from `IN ($1, $2, ...)` to a single bound
   * parameter (`json_each` on SQLite/D1, `= ANY` / `<> ALL` on PostgreSQL) so
   * large lists never hit driver parameter ceilings (`100` on D1, `32766` on
   * SQLite, `65535` on PostgreSQL) while small lists and partial indexes keep
   * plain `IN (...)`.
   */
  public static readonly LARGE_IN_ARRAY_THRESHOLD = 32;

  protected readonly alepha = $inject(Alepha);

  /**
   * Convert a query object to a SQL query.
   */
  public toSQL(
    query: PgQueryWhereOrSQL<ZObject>,
    options: {
      schema: ZObject;
      col: (key: string) => PgColumn;
      joins?: PgJoin[];
      dialect: "postgresql" | "sqlite";
      forceInlineInArray?: boolean;
    },
  ): SQL | undefined {
    const { schema, col, joins } = options;
    const conditions: SQL[] = [];

    if (isSQLWrapper(query)) {
      conditions.push(query as SQL);
    } else {
      const where = query as Record<string, any>;
      const keys = Object.keys(where) as Array<keyof PgQueryWhere<ZObject>>;

      for (const key of keys) {
        const operator = where[key] as SQL;

        // Drizzle silently drops `undefined` from WHERE, so a broken filter
        // becomes an unfiltered query. Fail loudly instead; callers that want
        // an optional filter must omit the key.
        if (operator === undefined) {
          throw new AlephaError(
            `Query filter '${key}' is explicitly undefined. ` +
              `An undefined condition would be silently dropped from the WHERE clause; ` +
              `omit the key instead if the filter is optional.`,
          );
        }

        // `null` is the same leak in JSON clothing: a request body or a saved
        // view carries `null` where code carries `undefined`, and a bare
        // `{ col: null }` reached the driver as no condition at all. NULL
        // matching has an explicit spelling, `{ isNull: true }`.
        if (operator === null) {
          throw new AlephaError(
            `Query filter '${key}' is null. ` +
              `A null condition would be silently dropped from the WHERE clause; ` +
              `use { isNull: true } to match NULL, or omit the key if the filter is optional.`,
          );
        }

        // Handle joins - check if this key matches a join at the current level
        if (
          typeof where[key] === "object" &&
          where[key] != null &&
          !Array.isArray(where[key]) &&
          joins?.length
        ) {
          // Find the join that matches this key (at the current level, without parent filtering)
          const matchingJoins = joins.filter((j) => j.key === key);
          if (matchingJoins.length > 0) {
            // Use the first matching join (they should all have the same schema)
            const join = matchingJoins[0];

            // Build the full path to this join
            const joinPath = join.parent ? `${join.parent}.${key}` : key;

            // Find child joins: those whose parent starts with this join's path
            const childJoins = joins.filter((j) => {
              if (!j.parent) return false;
              // Child's parent should be exactly our path, or start with our path + "."
              return (
                j.parent === joinPath || j.parent.startsWith(`${joinPath}.`)
              );
            });

            // For recursion, we need to restructure child joins
            // Remove the current path prefix from parent keys
            const recursiveJoins = childJoins.map((j) => {
              const newParent =
                j.parent === joinPath
                  ? undefined
                  : j.parent!.substring(joinPath.length + 1);
              return {
                ...j,
                parent: newParent,
              };
            });

            const sql = this.toSQL(where[key], {
              schema: join.schema,
              col: join.col,
              joins: recursiveJoins.length > 0 ? recursiveJoins : undefined,
              dialect: options.dialect,
              forceInlineInArray: options.forceInlineInArray,
            });
            if (sql) {
              conditions.push(sql);
            }
            continue;
          }
        }

        // Only `and` / `or` carry a list of nested CONDITIONS. Any other key is
        // a column name, and an array under a column name is a VALUE: the
        // shorthand `PgQueryWhereOperators` documents for an array column
        // (`{ tags: ["x", "y"] }`). Recursing into it treated each element as a
        // condition object, so `Object.keys("x")` asked for a column literally
        // named `0` and the query died with "Column '0' not found".
        if (Array.isArray(operator) && (key === "and" || key === "or")) {
          const operations: SQL[] = operator
            .map((it) => {
              if (isSQLWrapper(it)) {
                return it as SQL;
              }
              return this.toSQL(it as PgQueryWhere<ZObject>, {
                schema,
                col,
                joins, // Pass joins through recursively
                dialect: options.dialect,
                forceInlineInArray: options.forceInlineInArray,
              });
            })
            .filter((it) => it != null);

          // "Any of" over no condition is false, as an empty `inArray` is.
          // drizzle's `or()` answers `undefined` for it, which dropped the
          // filter: `deleteMany({ or: ids.map(...) })` with no id emptied
          // the table. A member that states no condition (`{}`) is left out,
          // so `{ or: [{}] }` has none left and matches no row either.
          if (key === "or" && operations.length === 0) {
            conditions.push(sql`1 = 0`);
            continue;
          }

          // Combine with the sibling conditions instead of returning early:
          // an early return here silently DROPPED every other key of the
          // where (e.g. `{ userId: {...}, or: [...] }` matched ALL users).
          const combined =
            key === "and" ? and(...operations) : or(...operations);
          if (combined) {
            conditions.push(combined);
          }
          continue;
        }

        if (key === "not") {
          const where = this.toSQL(operator as PgQueryWhereOrSQL<ZObject>, {
            schema,
            col,
            joins, // Pass joins through recursively
            dialect: options.dialect,
            forceInlineInArray: options.forceInlineInArray,
          });
          const negated = not(where);
          if (negated) {
            conditions.push(negated);
          }
          continue;
        }

        if (key === "exists") {
          conditions.push(exists(operator as SQLWrapper));
          continue;
        }

        if (key === "notExists") {
          conditions.push(notExists(operator as SQLWrapper));
          continue;
        }

        if (operator != null) {
          const column = col(key);
          const sql = this.mapOperatorToSql(
            operator,
            column,
            schema,
            key,
            options.dialect,
            options.forceInlineInArray,
          );
          if (sql) {
            conditions.push(sql);
          }
        }
      }
    }

    if (conditions.length === 1) {
      return conditions[0];
    }

    return and(...conditions);
  }

  /**
   * Every key {@link mapOperatorToSql} reads as an operator.
   */
  protected readonly filterOperatorKeys = [
    "eq",
    "ne",
    "gt",
    "gte",
    "lt",
    "lte",
    "inArray",
    "notInArray",
    "isNull",
    "isNotNull",
    "like",
    "notLike",
    "ilike",
    "notIlike",
    "eqInsensitive",
    "contains",
    "containsSensitive",
    "startsWith",
    "endsWith",
    "between",
    "notBetween",
    "arrayContains",
    "arrayContained",
    "arrayOverlaps",
  ];

  /**
   * Check if an object has any filter operator properties.
   */
  protected hasFilterOperatorProperties(obj: any): boolean {
    if (!obj || typeof obj !== "object") return false;

    return this.filterOperatorKeys.some((key) => key in obj);
  }

  /**
   * Refuse an operator whose value is `undefined` or `null`.
   *
   * Every operator is read with `!= null`, so one carrying no value emits no
   * condition and the statement runs without that filter: a `findMany`
   * returns every row, a `deleteMany` deletes them. `null` is the same leak
   * in JSON clothing (a request body or a saved view carries `null` where
   * code carries `undefined`), and NULL matching has its own spelling,
   * `isNull` / `isNotNull`.
   */
  protected assertOperatorValues(
    operator: Record<string, unknown>,
    columnName?: string,
  ): void {
    for (const key of this.filterOperatorKeys) {
      if (!(key in operator)) continue;
      const value = operator[key];
      if (value === undefined) {
        throw new AlephaError(
          `Query filter${columnName ? ` '${columnName}'` : ""} has '${key}: undefined'. ` +
            `An undefined condition would be silently dropped from the WHERE clause; ` +
            `omit the operator instead if the filter is optional.`,
        );
      }
      if (value === null) {
        throw new AlephaError(
          `Query filter${columnName ? ` '${columnName}'` : ""} has '${key}: null'. ` +
            `A null condition would be silently dropped from the WHERE clause; ` +
            `use { isNull: true } to match NULL, or omit the operator if the filter is optional.`,
        );
      }
    }
  }

  /**
   * Catch an operator object whose key is a near-miss for a real one.
   *
   * A value like `{ in: [1, 2] }` (the SQL spelling) instead of
   * `{ inArray: [1, 2] }` has no recognised operator key, so it fell through
   * to the direct-value branch and produced `eq(column, <object>)`: at best
   * a serialization error, at worst a query that silently matches nothing.
   *
   * Deliberately narrow: only names that are known aliases of real operators
   * are rejected. A plain object is a legitimate equality value for a JSON
   * column, and rejecting every unrecognised object would break that.
   */
  protected assertNotMistypedOperator(value: any, columnName?: string): void {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      value instanceof Date ||
      isSQLWrapper(value)
    ) {
      return;
    }

    const aliases: Record<string, string> = {
      in: "inArray",
      notIn: "notInArray",
      nin: "notInArray",
      neq: "ne",
      not: "ne",
      equals: "eq",
      greaterThan: "gt",
      lessThan: "lt",
      isNotNULL: "isNotNull",
    };

    for (const key of Object.keys(value)) {
      const suggestion = aliases[key];
      if (suggestion) {
        throw new AlephaError(
          `Query filter${columnName ? ` '${columnName}'` : ""} uses unknown operator '${key}'. Did you mean '${suggestion}'? An unrecognised operator object is treated as a literal value, which matches nothing.`,
        );
      }
    }
  }

  /**
   * Whether a `drizzle` codec is registered. None is, in the framework
   * itself, so a where-clause value is compared as given, as it always was.
   * Validating it against its column is a behaviour change left to the
   * owner's decision (#Q2684).
   */
  protected hasDrizzleCodec(): boolean {
    try {
      this.alepha.codec.getCodec("drizzle");
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The schema of one column, when the caller knows it.
   */
  protected fieldSchema(
    columnSchema: ZObject | undefined,
    columnName: string | undefined,
  ): ZType | undefined {
    if (!columnSchema || !columnName) {
      return undefined;
    }
    try {
      return z.schema.shape(columnSchema)[columnName];
    } catch {
      return undefined;
    }
  }

  /**
   * Map a filter operator to a SQL query.
   */
  public mapOperatorToSql(
    operator: any,
    column: PgColumn,
    columnSchema?: ZObject,
    columnName?: string,
    dialect: "postgresql" | "sqlite" = "postgresql",
    forceInlineInArray?: boolean,
  ): SQL | undefined {
    // Encode a VALUE for this column through the `drizzle` codec, when one
    // is registered. No error is swallowed: this used to wrap the call in a
    // catch-all, which hid that no `drizzle` codec exists in the framework,
    // so every call threw "codec not found" and the raw value was sent. That
    // is still what happens (see `hasDrizzleCodec`), now said out loud; a
    // registered codec's validation error propagates unchanged.
    const encodeValue = (value: any): any => {
      if (value == null) {
        return value;
      }

      // A column or an SQL fragment (a subquery, `sqlx.ago()`) is compared
      // as it is: drizzle renders it, and there is nothing to encode.
      if (isSQLWrapper(value)) {
        return value;
      }

      const fieldSchema = this.fieldSchema(columnSchema, columnName);
      if (!fieldSchema || !this.hasDrizzleCodec()) {
        return value;
      }
      return this.alepha.codec.encode(fieldSchema, value, {
        encoder: "drizzle",
      });
    };

    // A pattern (`like`, `ilike`, `contains`, `containsSensitive`,
    // `startsWith`, `endsWith`, and `eqInsensitive`, which compares lowered
    // text) is text for SQL, not a column value: `%abc%` is no uuid, email or
    // enum member, and validating it against the column would refuse every
    // such search. Passed as is.
    const patternValue = (value: any): any => value;

    // A pattern is matched against text. On Postgres four kinds of column
    // are not text and hold the same text on SQLite: a structured column
    // (jsonb, json, an array) holds its JSON text there, so one
    // `like: '%"bug"%'` means the same on both dialects, and a uuid or a
    // real enum holds its value. Those are read as text, where Postgres
    // refused each outright (`operator does not exist: text[] ~~ unknown`).
    // `jsonb::text` puts a space after each `:` and `,`, so a pattern can
    // name a key or a value, not a `"key":"value"` pair.
    //
    // Nothing else is cast: the text of a timestamp, a date, a boolean or a
    // number is not the same on the two dialects (and a timestamp's depends
    // on the session's time zone), so a pattern on one keeps failing on
    // Postgres rather than answering differently per dialect.
    const patternTarget = (): SQL | PgColumn => {
      if (dialect !== "postgresql") return column;
      const meta = column as {
        getSQLType?: () => string;
        dimensions?: number;
        columnType?: string;
      };
      // drizzle marks an array by its `dimensions`; the SQL type is the
      // element's (`text` for a `text[]`).
      if ((meta.dimensions ?? 0) > 0) {
        return sql`array_to_json(${column})::text`;
      }
      const type =
        typeof meta.getSQLType === "function" ? meta.getSQLType() : "";
      if (
        type === "jsonb" ||
        type === "json" ||
        type === "uuid" ||
        meta.columnType === "PgEnumColumn" ||
        meta.columnType === "PgEnumObjectColumn"
      ) {
        return sql`${column}::text`;
      }
      return column;
    };

    // Helper function to encode array values
    const encodeArray = (values: any[]): any[] => {
      return values.map((v) => encodeValue(v));
    };

    // If operator is not an object, OR it's an object but doesn't have any filter operator properties,
    // treat it as a direct value (e.g., string, number, Date, Dayjs, etc.)
    if (
      typeof operator !== "object" ||
      operator == null ||
      !this.hasFilterOperatorProperties(operator)
    ) {
      this.assertNotMistypedOperator(operator, columnName);
      return eq(column, encodeValue(operator));
    }

    const conditions: SQL[] = [];

    // An operator carrying no value would be silently dropped, leaving no
    // condition at all: refused for every operator, not `eq` alone.
    this.assertOperatorValues(operator, columnName);

    if (operator?.eq != null) {
      conditions.push(eq(column, encodeValue(operator.eq)));
    }

    if (operator?.ne != null) {
      conditions.push(ne(column, encodeValue(operator.ne)));
    }

    if (operator?.gt != null) {
      conditions.push(gt(column, encodeValue(operator.gt)));
    }

    if (operator?.gte != null) {
      conditions.push(gte(column, encodeValue(operator.gte)));
    }

    if (operator?.lt != null) {
      conditions.push(lt(column, encodeValue(operator.lt)));
    }

    if (operator?.lte != null) {
      conditions.push(lte(column, encodeValue(operator.lte)));
    }

    // A subquery (`repository.subquery(where, "id")`) is a list the database
    // computes. For literal arrays, an empty `inArray` matches no rows (`1 = 0`),
    // composing cleanly with AND, OR, NOT, aggregates, subqueries, and writes;
    // `notInArray: []` still throws to prevent accidental unfiltered writes.
    if (operator?.inArray != null && isSQLWrapper(operator.inArray)) {
      conditions.push(inArray(column, operator.inArray));
    } else if (operator?.inArray != null) {
      if (!Array.isArray(operator.inArray)) {
        throw new AlephaError("inArray operator requires an array of values");
      }
      if (operator.inArray.length === 0) {
        conditions.push(sql`1 = 0`);
      } else {
        conditions.push(
          this.inArraySql(column, encodeArray(operator.inArray), dialect, {
            forceInline: forceInlineInArray,
          }),
        );
      }
    }

    if (operator?.notInArray != null && isSQLWrapper(operator.notInArray)) {
      conditions.push(notInArray(column, operator.notInArray));
    } else if (operator?.notInArray != null) {
      if (
        !Array.isArray(operator.notInArray) ||
        operator.notInArray.length === 0
      ) {
        throw new AlephaError(
          "notInArray operator requires at least one value",
        );
      }
      conditions.push(
        this.inArraySql(column, encodeArray(operator.notInArray), dialect, {
          negated: true,
          forceInline: forceInlineInArray,
        }),
      );
    }

    // Presence is NOT the signal: the VALUE is. `!= null` made
    // `{ isNull: false }` emit `IS NULL`, the exact opposite predicate, because
    // `false != null` is true. Nothing in the where builder is allowed to mean
    // the reverse of what it reads as, so both flags now branch on the boolean.
    if (operator?.isNull != null) {
      conditions.push(operator.isNull ? isNull(column) : isNotNull(column));
    }

    if (operator?.isNotNull != null) {
      conditions.push(operator.isNotNull ? isNotNull(column) : isNull(column));
    }

    if (operator?.like != null) {
      conditions.push(like(patternTarget(), patternValue(operator.like)));
    }

    if (operator?.notLike != null) {
      conditions.push(notLike(patternTarget(), patternValue(operator.notLike)));
    }

    if (operator?.eqInsensitive != null) {
      // Equality, not a pattern: no LIKE metacharacters are involved, so a
      // raw user-supplied value cannot act as a wildcard.
      if (dialect === "sqlite") {
        // `COLLATE NOCASE` rather than `LOWER()` on both sides, and the
        // reason is the index, not the comparison: the two fold the same
        // ASCII range, but sqlite narrows on an index column only when the
        // predicate matches the key it was built from. Entities declare
        // case-insensitive uniqueness through `ctx.caseInsensitive`, which
        // emits `col COLLATE NOCASE`, so a `LOWER()` predicate against
        // `users` still finds the index and still seeks on `realm` - and then
        // filters every row in that realm by hand. On a single-realm
        // deployment that is the whole table, on the login path, on every
        // sign-in.
        conditions.push(
          sql`${column} = ${patternValue(operator.eqInsensitive)} COLLATE NOCASE`,
        );
      } else {
        conditions.push(
          sql`LOWER(${column}) = LOWER(${patternValue(operator.eqInsensitive)})`,
        );
      }
    }

    if (operator?.ilike != null) {
      if (dialect === "sqlite") {
        // SQLite doesn't have ilike, use LOWER() for case-insensitive matching
        conditions.push(
          sql`LOWER(${column}) LIKE LOWER(${patternValue(operator.ilike)})`,
        );
      } else {
        conditions.push(ilike(patternTarget(), patternValue(operator.ilike)));
      }
    }

    if (operator?.notIlike != null) {
      if (dialect === "sqlite") {
        // SQLite doesn't have ilike, use LOWER() for case-insensitive matching
        conditions.push(
          sql`LOWER(${column}) NOT LIKE LOWER(${patternValue(operator.notIlike)})`,
        );
      } else {
        conditions.push(
          notIlike(patternTarget(), patternValue(operator.notIlike)),
        );
      }
    }

    if (operator?.contains != null) {
      // Escape LIKE special characters to prevent wildcard injection
      const escapedValue = String(operator.contains)
        .replace(/\\/g, "\\\\") // Escape backslash first
        .replace(/%/g, "\\%") // Escape %
        .replace(/_/g, "\\_"); // Escape _

      if (dialect === "sqlite") {
        // SQLite doesn't have ilike, use LOWER() for case-insensitive matching
        // ESCAPE '\\' is required for SQLite to recognize backslash as escape character
        conditions.push(
          sql`LOWER(${column}) LIKE LOWER(${patternValue(`%${escapedValue}%`)}) ESCAPE '\\'`,
        );
      } else {
        conditions.push(
          ilike(patternTarget(), patternValue(`%${escapedValue}%`)),
        );
      }
    }

    if (operator?.containsSensitive != null) {
      const value = String(operator.containsSensitive);
      if (dialect === "sqlite") {
        // Not LIKE, which folds ASCII case on SQLite. `instr` compares the
        // text as it is and knows no wildcard, so nothing is escaped.
        conditions.push(sql`instr(${column}, ${patternValue(value)}) > 0`);
      } else {
        const escapedValue = value.replace(/[\\%_]/g, "\\$&");
        conditions.push(
          like(patternTarget(), patternValue(`%${escapedValue}%`)),
        );
      }
    }

    if (operator?.startsWith != null) {
      // Escape LIKE special characters to prevent wildcard injection
      const escapedValue = String(operator.startsWith)
        .replace(/\\/g, "\\\\") // Escape backslash first
        .replace(/%/g, "\\%") // Escape %
        .replace(/_/g, "\\_"); // Escape _

      if (dialect === "sqlite") {
        // SQLite doesn't have ilike, use LOWER() for case-insensitive matching
        conditions.push(
          sql`LOWER(${column}) LIKE LOWER(${patternValue(`${escapedValue}%`)}) ESCAPE '\\'`,
        );
      } else {
        conditions.push(
          ilike(patternTarget(), patternValue(`${escapedValue}%`)),
        );
      }
    }

    if (operator?.endsWith != null) {
      // Escape LIKE special characters to prevent wildcard injection
      const escapedValue = String(operator.endsWith)
        .replace(/\\/g, "\\\\") // Escape backslash first
        .replace(/%/g, "\\%") // Escape %
        .replace(/_/g, "\\_"); // Escape _

      if (dialect === "sqlite") {
        // SQLite doesn't have ilike, use LOWER() for case-insensitive matching
        conditions.push(
          sql`LOWER(${column}) LIKE LOWER(${patternValue(`%${escapedValue}`)}) ESCAPE '\\'`,
        );
      } else {
        conditions.push(
          ilike(patternTarget(), patternValue(`%${escapedValue}`)),
        );
      }
    }

    if (operator?.between != null) {
      if (!Array.isArray(operator.between) || operator.between.length !== 2) {
        throw new AlephaError(
          "between operator requires exactly 2 values [min, max]",
        );
      }
      conditions.push(
        between(
          column,
          encodeValue(operator.between[0]),
          encodeValue(operator.between[1]),
        ),
      );
    }

    if (operator?.notBetween != null) {
      if (
        !Array.isArray(operator.notBetween) ||
        operator.notBetween.length !== 2
      ) {
        throw new AlephaError(
          "notBetween operator requires exactly 2 values [min, max]",
        );
      }
      conditions.push(
        notBetween(
          column,
          encodeValue(operator.notBetween[0]),
          encodeValue(operator.notBetween[1]),
        ),
      );
    }

    // The array operators map to postgres array functions (`@>`, `<@`, `&&`).
    // SQLite/D1 store a string array as JSON text, so emitting them there
    // produced invalid SQL or silently wrong semantics. `arrayContains` has a
    // sqlite form over that text (below); the other two fail loudly rather
    // than run a query that means something else.
    const assertArrayOperatorSupported = (name: string) => {
      if (dialect === "sqlite") {
        throw new AlephaError(
          `Filter operator '${name}' is not supported on sqlite/D1: array columns are stored as JSON text there, so postgres array operators cannot apply. Filter in the handler, or model the values as a related table.`,
        );
      }
    };

    if (operator?.arrayContains != null) {
      if (dialect === "sqlite") {
        // One `json_each` membership test per element, ANDed: the row holds
        // every element. Empty is refused, as drizzle refuses it on postgres.
        const values = operator.arrayContains as unknown;
        if (!Array.isArray(values) || values.length === 0) {
          throw new AlephaError(
            "arrayContains requires a non-empty array of values",
          );
        }
        conditions.push(
          and(
            ...values.map(
              (value) =>
                sql`EXISTS (SELECT 1 FROM json_each(${column}) WHERE value = ${value})`,
            ),
          )!,
        );
      } else {
        conditions.push(
          arrayContains(column, encodeValue(operator.arrayContains)),
        );
      }
    }

    if (operator?.arrayContained != null) {
      assertArrayOperatorSupported("arrayContained");
      conditions.push(
        arrayContained(column, encodeValue(operator.arrayContained)),
      );
    }

    if (operator?.arrayOverlaps != null) {
      assertArrayOperatorSupported("arrayOverlaps");
      conditions.push(
        arrayOverlaps(column, encodeValue(operator.arrayOverlaps)),
      );
    }

    if (conditions.length === 0) {
      return undefined;
    }

    if (conditions.length === 1) {
      return conditions[0];
    }

    return and(...conditions);
  }

  /**
   * Compile a non-empty `inArray` or `notInArray` predicate.
   *
   * Small lists emit plain `IN ($1, ...)` / `NOT IN ($1, ...)`. Lists larger
   * than {@link LARGE_IN_ARRAY_THRESHOLD} use a single bound parameter so a
   * large query never hits driver parameter limits (`100` on Cloudflare D1,
   * `32766` on SQLite, `65535` on PostgreSQL) while preserving exact single-
   * statement semantics for `NOT IN`, `OR`, `ORDER BY` + `LIMIT`, aggregates,
   * subqueries, and writes.
   */
  public inArraySql(
    column: PgColumn,
    values: unknown[],
    dialect: "postgresql" | "sqlite",
    options?: {
      negated?: boolean;
      forceInline?: boolean;
    },
  ): SQL {
    const negated = options?.negated ?? false;

    if (
      !options?.forceInline &&
      values.length > QueryManager.LARGE_IN_ARRAY_THRESHOLD &&
      !values.some((value) => isSQLWrapper(value))
    ) {
      const meta = column as {
        mapToDriverValue?: (value: unknown) => unknown;
        getSQLType?: () => string;
      };
      const mapValue =
        typeof meta.mapToDriverValue === "function"
          ? (value: unknown) =>
              value == null ? value : meta.mapToDriverValue!(value)
          : (value: unknown) => value;

      if (dialect === "sqlite") {
        const sqlType =
          typeof meta.getSQLType === "function"
            ? meta.getSQLType().toLowerCase().trim()
            : "";
        if (sqlType !== "blob") {
          let canEncodeJson = true;
          const mapped: unknown[] = [];
          for (let i = 0; i < values.length; i++) {
            const v = mapValue(values[i]);
            if (v instanceof Uint8Array) {
              canEncodeJson = false;
              break;
            }
            if (typeof v === "bigint") {
              if (sqlType === "integer") {
                const asNum = Number(v);
                if (!Number.isSafeInteger(asNum)) {
                  canEncodeJson = false;
                  break;
                }
                mapped.push(asNum);
              } else {
                mapped.push(v.toString());
              }
            } else {
              mapped.push(v);
            }
          }
          if (canEncodeJson) {
            const payload = JSON.stringify(mapped);
            return negated
              ? sql`${column} NOT IN (SELECT value FROM json_each(${payload}))`
              : sql`${column} IN (SELECT value FROM json_each(${payload}))`;
          }
        }
      } else {
        const pgArrayType = this.resolvePgArrayType(column);
        if (pgArrayType) {
          const mapped = values.map((v) => mapValue(v));
          return negated
            ? sql`${column} <> ALL(${sql.param(mapped)}::${sql.raw(pgArrayType)})`
            : sql`${column} = ANY(${sql.param(mapped)}::${sql.raw(pgArrayType)})`;
        }
      }
    }

    return negated ? notInArray(column, values) : inArray(column, values);
  }

  /**
   * Resolve the PostgreSQL array type cast (e.g. `integer[]`, `text[]`,
   * `"schema"."my_enum"[]`) for a scalar column, or `undefined` when the column
   * should fall back to standard `IN (...)`.
   */
  protected resolvePgArrayType(column: PgColumn): string | undefined {
    const meta = column as {
      getSQLType?: () => string;
      dimensions?: number;
      columnType?: string;
      enum?: { enumName?: string; schema?: string };
    };
    if ((meta.dimensions ?? 0) > 0) {
      return undefined;
    }
    if (
      meta.columnType === "PgEnumColumn" ||
      meta.columnType === "PgEnumObjectColumn"
    ) {
      const enumName =
        meta.enum?.enumName ??
        (typeof meta.getSQLType === "function" ? meta.getSQLType() : undefined);
      if (!enumName) {
        return undefined;
      }
      const quote = (id: string) => `"${id.replace(/"/g, '""')}"`;
      const schema = meta.enum?.schema;
      return schema
        ? `${quote(schema)}.${quote(enumName)}[]`
        : `${quote(enumName)}[]`;
    }
    const raw =
      typeof meta.getSQLType === "function"
        ? meta.getSQLType().toLowerCase().trim()
        : "";
    if (
      raw === "integer" ||
      raw === "int" ||
      raw === "int4" ||
      raw === "serial"
    ) {
      return "integer[]";
    }
    if (raw === "bigint" || raw === "int8" || raw === "bigserial") {
      return "bigint[]";
    }
    if (raw === "smallint" || raw === "int2" || raw === "smallserial") {
      return "smallint[]";
    }
    if (raw === "double precision" || raw === "float8") {
      return "double precision[]";
    }
    if (raw === "real" || raw === "float4") {
      return "real[]";
    }
    if (
      raw === "numeric" ||
      raw.startsWith("numeric(") ||
      raw === "decimal" ||
      raw.startsWith("decimal(")
    ) {
      return "numeric[]";
    }
    if (
      raw === "text" ||
      raw === "varchar" ||
      raw.startsWith("varchar(") ||
      raw === "character varying" ||
      raw.startsWith("character varying(") ||
      raw === "char" ||
      raw.startsWith("char(") ||
      raw === "character" ||
      raw.startsWith("character(")
    ) {
      return "text[]";
    }
    if (raw === "uuid") {
      return "uuid[]";
    }
    if (raw === "boolean" || raw === "bool") {
      return "boolean[]";
    }
    if (
      raw === "timestamptz" ||
      (raw.startsWith("timestamp") && raw.includes("with time zone"))
    ) {
      return "timestamptz[]";
    }
    if (
      raw === "timestamp" ||
      raw.startsWith("timestamp(") ||
      (raw.startsWith("timestamp") && raw.includes("without time zone"))
    ) {
      return "timestamp[]";
    }
    if (raw === "date") {
      return "date[]";
    }
    return undefined;
  }

  /**
   * The rows one page reads, with the rules every `paginate` follows:
   *
   * - `size` is in `[1, 100]` (default 10) and `page` is `>= 0`, or it
   *   throws. A direct call is held to the bounds `pageQuerySchema` puts on
   *   a request: `size: 0` used to mean `limit 0`, which `findMany` read as
   *   "no limit", and `totalPages` divided by zero.
   * - `limit` and `offset` in the query are refused: paging is the
   *   `PageQuery`'s job, and two sources for it disagreed silently.
   * - `pagination.sort` wins over the query's `orderBy`, which is the
   *   default order. Refusing both would turn every `?sort=` against a
   *   repository with a default order into an error.
   */
  public pageWindow(
    pagination: PageQuery,
    query: { limit?: unknown; offset?: unknown; orderBy?: unknown },
    tableName: string,
  ): { limit: number; offset: number; orderBy: unknown } {
    if (query.limit !== undefined || query.offset !== undefined) {
      throw new AlephaError(
        `paginate on '${tableName}' was given 'limit' or 'offset' in its query: page with the PageQuery's 'page' and 'size', or use findMany.`,
      );
    }
    const size = pagination.size ?? 10;
    const page = pagination.page ?? 0;
    if (!Number.isInteger(size) || size < 1 || size > 100) {
      throw new AlephaError(
        `paginate on '${tableName}': size must be an integer in [1, 100], got ${size}. Use findMany for a bulk read.`,
      );
    }
    if (!Number.isInteger(page) || page < 0) {
      throw new AlephaError(
        `paginate on '${tableName}': page must be an integer >= 0, got ${page}.`,
      );
    }
    return {
      limit: size,
      offset: page * size,
      orderBy: pagination.sort
        ? this.parsePaginationSort(pagination.sort)
        : query.orderBy,
    };
  }

  /**
   * Parse pagination sort string to orderBy format.
   * Format: "firstName,-lastName" -> [{ column: "firstName", direction: "asc" }, { column: "lastName", direction: "desc" }]
   * - Columns separated by comma
   * - Prefix with '-' for DESC direction
   *
   * @param sort Pagination sort string
   * @returns OrderBy array or single object
   */
  public parsePaginationSort(
    sort: string,
  ):
    | Array<{ column: string; direction: "asc" | "desc" }>
    | { column: string; direction: "asc" | "desc" } {
    const fields = sort.split(",").map((field) => field.trim());

    const orderByClauses = fields.map((field) => {
      if (field.startsWith("-")) {
        return {
          column: field.substring(1),
          direction: "desc" as const,
        };
      }
      return {
        column: field,
        direction: "asc" as const,
      };
    });

    // Return single object if only one field, array if multiple
    return orderByClauses.length === 1 ? orderByClauses[0] : orderByClauses;
  }

  /**
   * Normalize orderBy parameter to array format.
   * Supports 3 modes:
   * 1. String: "name" -> [{ column: "name", direction: "asc" }]
   * 2. Object: { column: "name", direction: "desc" } -> [{ column: "name", direction: "desc" }]
   * 3. Array: [{ column: "name" }, { column: "age", direction: "desc" }] -> normalized array
   *
   * @param orderBy The orderBy parameter
   * @returns Normalized array of order by clauses
   */
  public normalizeOrderBy(
    orderBy: any,
  ): Array<{ column: string; direction: "asc" | "desc" }> {
    // Mode 1: String -> single column, ASC by default
    if (typeof orderBy === "string") {
      return [{ column: orderBy, direction: "asc" }];
    }

    // Mode 2: Single object -> convert to array
    if (!Array.isArray(orderBy) && typeof orderBy === "object") {
      return [this.orderByClause(orderBy, orderBy)];
    }

    // Mode 3: Array -> normalize each item with default direction
    if (Array.isArray(orderBy)) {
      return orderBy.map((item) => this.orderByClause(item, orderBy));
    }

    return [];
  }

  /**
   * One clause, refusing a shape that has no column.
   *
   * `{ title: "asc" }` looks like an order-by and is not one: the shape is
   * `{ column, direction }`. Left alone it reaches the database as
   * `order by "undefined"`, and the driver's answer names a column nobody
   * wrote. TypeScript rejects it; this is for the callers TypeScript does not
   * reach.
   */
  protected orderByClause(
    item: any,
    orderBy: unknown,
  ): { column: string; direction: "asc" | "desc" } {
    if (typeof item?.column !== "string") {
      throw new AlephaError(
        `Invalid orderBy: expected { column, direction? }, got ${JSON.stringify(orderBy)}. ` +
          "A plain { column: direction } map is not the same shape.",
      );
    }

    return { column: item.column, direction: item.direction ?? "asc" };
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export interface PgJoin {
  table: string;
  schema: ZObject;
  key: string;
  col: (key: string) => PgColumn;
  parent?: string;
}
