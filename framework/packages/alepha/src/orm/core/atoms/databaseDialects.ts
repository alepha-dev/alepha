import { $atom, z } from "alepha";

/**
 * The dialects `db.dialects` lists in `alepha.config.ts`, baked into the
 * server build as `__ALEPHA_DB_DIALECTS__` (a JSON array), since the
 * production bundle never reads `alepha.config.ts`.
 */
declare const __ALEPHA_DB_DIALECTS__: string | undefined;

/**
 * The migration dialects the app keeps, as `alepha.config.ts` declares them
 * under `db.dialects`.
 *
 * Empty unless the build baked a list in (or a test sets one): an app that
 * declares nothing is not checked. With a list, the database driver refuses to
 * start on a dialect it leaves out, since there are no migrations for it.
 */
export const databaseDialects = $atom({
  name: "alepha.orm.dialects",
  description: "Migration dialects the app keeps (db.dialects)",
  schema: z.object({
    dialects: z.array(z.enum(["sqlite", "postgres"])).optional(),
  }),
  default: {},
});

/**
 * The list the build baked in, or undefined when it baked none.
 */
export const bakedDatabaseDialects = ():
  | Array<"sqlite" | "postgres">
  | undefined => {
  if (typeof __ALEPHA_DB_DIALECTS__ === "undefined") {
    return undefined;
  }
  try {
    const parsed = JSON.parse(__ALEPHA_DB_DIALECTS__);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};
