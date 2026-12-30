/**
 * The rows of a raw `db.execute()` on Postgres.
 *
 * `drizzle-orm/postgres` answers `{ rows, rowCount, command }`, as
 * `drizzle-orm/node-postgres` and `drizzle-orm/pglite` do. An app's own
 * provider on `drizzle-orm/postgres-js` answers the rows themselves.
 *
 * @internal
 */
export const rawRows = (result: unknown): Array<Record<string, unknown>> =>
  Array.isArray(result)
    ? result
    : (result as { rows: Array<Record<string, unknown>> }).rows;
