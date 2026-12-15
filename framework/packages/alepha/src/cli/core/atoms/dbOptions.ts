import { $atom, type Infer, z } from "alepha";

/**
 * A migrations dialect, named as its folder under `migrations/`.
 */
export type DbDialect = "sqlite" | "postgres";

/**
 * The database options of `alepha.config.ts`, read by `alepha db` and baked
 * into the server build.
 */
export const dbOptions = $atom({
  name: "alepha.cli.db.options",
  description: "Database options of alepha.config.ts",
  schema: z.object({
    /**
     * The dialects the app keeps migrations for, each one a folder under
     * `migrations/`. Both by default.
     *
     * An app that only ever runs SQLite lists `["sqlite"]`: `alepha db`
     * generates and checks `migrations/sqlite` alone, a custom migration needs
     * no Postgres twin, and the built server refuses to start on Postgres.
     */
    dialects: z
      .array(z.enum(["sqlite", "postgres"]))
      .min(1)
      .optional(),
  }),
  default: {},
  serverOnly: true,
});

export type DbOptions = Infer<typeof dbOptions.schema>;

/**
 * The dialects an app keeps: what `db.dialects` lists, deduplicated, in a
 * stable order, or both when it lists nothing.
 */
export const configuredDialects = (options: DbOptions): DbDialect[] => {
  const listed = options.dialects ?? ["sqlite", "postgres"];
  return (["sqlite", "postgres"] as const).filter((it) => listed.includes(it));
};
