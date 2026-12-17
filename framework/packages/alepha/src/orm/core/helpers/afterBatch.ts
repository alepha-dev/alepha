import type { SQL } from "drizzle-orm";

/**
 * What a statement built by a repository does once the batch carrying it has
 * committed: invalidate the query cache, emit the `repository:*:after` event.
 * It receives the statement's own rows.
 */
export type AfterBatch = (rows: Record<string, unknown>[]) => Promise<void>;

/**
 * Write metadata tagged onto repository-built statements (`insertStatement`,
 * `updateStatement`, `deleteStatement`) so `DatabaseProvider.atomicBatch` can
 * report writes to runtime rules (such as `security.open-write`) even on D1.
 */
export interface BatchWriteMeta {
  op: "insert" | "update" | "delete";
  table: string;
}

const AFTER_BATCH = Symbol.for("alepha.orm.afterBatch");
const BATCH_WRITE_META = Symbol.for("alepha.orm.batchWriteMeta");

/**
 * Tag a repository-built write statement with its `op` and `table`.
 */
export const withBatchWriteMeta = (
  statement: SQL,
  meta: BatchWriteMeta,
): SQL => {
  Object.defineProperty(statement, BATCH_WRITE_META, { value: meta });
  return statement;
};

/**
 * Read the write metadata tagged on a repository statement, if any.
 */
export const batchWriteMetaOf = (
  statement: unknown,
): BatchWriteMeta | undefined =>
  statement && typeof statement === "object"
    ? (statement as { [BATCH_WRITE_META]?: BatchWriteMeta })[BATCH_WRITE_META]
    : undefined;

/**
 * Attach `hook` to a statement, for `DatabaseProvider.atomicBatch` to run
 * after the commit. The statement itself is unchanged.
 */
export const withAfterBatch = (statement: SQL, hook: AfterBatch): SQL => {
  Object.defineProperty(statement, AFTER_BATCH, { value: hook });
  return statement;
};

/**
 * The hook a statement carries, if a repository built it.
 */
export const afterBatchOf = (statement: unknown): AfterBatch | undefined =>
  statement && typeof statement === "object"
    ? (statement as { [AFTER_BATCH]?: AfterBatch })[AFTER_BATCH]
    : undefined;
