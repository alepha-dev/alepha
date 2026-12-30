import { AlephaError } from "alepha";

import { NodePostgresProvider } from "./NodePostgresProvider.ts";

/**
 * Bun PostgreSQL provider using Drizzle ORM on Drizzle Postgres, the
 * pure-JS driver bundled with `drizzle-orm` (`drizzle-orm/postgres`): the same
 * code as on Node.js, refused anywhere but on Bun.
 *
 * It used `Bun.SQL` until drizzle-orm rc.6, which refuses a string-mode
 * `timestamptz` on that driver (Bun decodes it to a `Date` and drops the
 * session's offset), and every Alepha timestamp is one (#Q4679).
 *
 * @example
 * ```ts
 * // Set DATABASE_URL environment variable
 * // DATABASE_URL=postgres://user:password@localhost:5432/database
 *
 * // Or configure programmatically
 * alepha.with({
 *   provide: DatabaseProvider,
 *   use: BunPostgresProvider,
 * });
 * ```
 */
export class BunPostgresProvider extends NodePostgresProvider {
  public override async connect(): Promise<void> {
    if (typeof Bun === "undefined") {
      throw new AlephaError(
        "BunPostgresProvider requires the Bun runtime. Use NodePostgresProvider for Node.js.",
      );
    }

    await super.connect();
  }
}
