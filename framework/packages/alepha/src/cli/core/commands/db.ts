import { type Alepha, $inject, z } from "alepha";
import { $command } from "alepha/command";
import type { DatabaseProvider, RepositoryProvider } from "alepha/orm";

import type { AppEntry } from "../providers/AppEntryProvider.ts";
import { DbMigrationService } from "../services/DbMigrationService.ts";
import { DrizzleKitRunner } from "../services/DrizzleKitRunner.ts";
import { MigrationSafetyChecker } from "../services/MigrationSafetyChecker.ts";

export class DbCommand {
  /**
   * The comment drizzle-kit writes at the top of a `--custom` migration.
   */
  public static readonly CUSTOM_MIGRATION_HEADER =
    MigrationSafetyChecker.CUSTOM_MIGRATION_HEADER;

  protected readonly drizzleCommandFlags = z.object({
    provider: z
      .text({
        description:
          "Migrations folder to target, 'sqlite' or 'postgres'. Migration commands cover both by default; apply, push and studio act on the database DATABASE_URL names.",
      })
      .optional(),
  });

  protected readonly migrationsService = $inject(DbMigrationService);
  protected readonly runner = $inject(DrizzleKitRunner);
  protected readonly safety = $inject(MigrationSafetyChecker);

  /**
   * Check if database migrations are up to date.
   */
  protected readonly check = $command({
    name: "check",
    mode: true,
    description: "Check if migration files are up to date",
    flags: this.drizzleCommandFlags,
    handler: async ({ flags, root }) => {
      await this.migrationsService.check({ root, provider: flags.provider });
    },
  });

  /**
   * Generate database migration files.
   */
  protected readonly create = $command({
    name: "create",
    mode: true,
    description: "Generate migration files from current schema",
    flags: this.drizzleCommandFlags.extend({
      custom: z
        .boolean()
        .describe(
          "Generate an empty migration file for custom SQL (e.g., for data migrations or manual adjustments)",
        )
        .optional(),
      name: z
        .text({
          description: "Name for the generated migration file",
        })
        .optional(),
      hints: z
        .text({
          description:
            "JSON array of drizzle-kit hints resolving ambiguous diffs (e.g. rename-vs-create). drizzle-kit exits with code 2 and prints the exact JSON to pass when a hint is required.",
          size: "rich",
        })
        .optional(),
    }),
    handler: async ({ flags, root }) => {
      await this.migrationsService.create({
        root,
        provider: flags.provider,
        custom: flags.custom,
        name: flags.name,
        hints: flags.hints,
      });
    },
  });

  /**
   * Collapse migration history into a single baseline migration.
   */
  protected readonly baselineCreate = $command({
    name: "create",
    mode: true,
    description:
      "Archive existing migrations and generate a single baseline migration from the current schema",
    flags: this.drizzleCommandFlags,
    handler: async ({ flags, root }) => {
      await this.migrationsService.baselineCreate({
        root,
        provider: flags.provider,
      });
    },
  });

  /**
   * Record the baseline migration as applied, without executing it.
   */
  protected readonly baselineMark = $command({
    name: "mark",
    mode: true,
    description:
      "Record the baseline migration as already applied, without executing it",
    flags: this.drizzleCommandFlags,
    handler: async ({ flags, root }) => {
      await this.migrationsService.baselineMark({
        root,
        provider: flags.provider,
      });
    },
  });

  /**
   * Push database schema changes directly to the database.
   */
  protected readonly push = $command({
    name: "push",
    mode: true,
    description: "Push database schema changes directly to the database",
    flags: this.drizzleCommandFlags.extend({
      dryRun: z
        .boolean()
        .describe("Preview SQL statements without executing them")
        .optional(),
    }),
    handler: async ({ root, flags }) => {
      await this.migrationsService.push({
        root,
        provider: flags.provider,
        dryRun: flags.dryRun,
      });
    },
  });

  /**
   * Apply pending database migrations.
   */
  protected readonly apply = $command({
    name: "apply",
    mode: true,
    description: "Apply pending migrations to the database",
    handler: async ({ root, run }) => {
      await this.migrationsService.apply({ root, run });
    },
  });

  /**
   * Launch Drizzle Studio database browser.
   */
  protected readonly studio = $command({
    name: "studio",
    mode: true,
    description: "Launch Drizzle Studio database browser",
    flags: this.drizzleCommandFlags,
    handler: async ({ root, flags }) => {
      await this.migrationsService.studio({ root, provider: flags.provider });
    },
  });

  /**
   * Parent command for migration operations.
   */
  protected readonly migrations = $command({
    name: "migrations",
    aliases: ["m"],
    description: "Manage database migrations",
    children: [this.check, this.create, this.apply],
    handler: async ({ help }) => {
      help();
    },
  });

  /**
   * Parent command for baseline operations.
   */
  protected readonly baseline = $command({
    name: "baseline",
    description:
      "Collapse migration history and record a baseline as already applied",
    children: [this.baselineCreate, this.baselineMark],
    handler: async ({ help }) => {
      help();
    },
  });

  /**
   * Report rows whose storage class disagrees with their column's type.
   */
  protected readonly doctor = $command({
    name: "doctor",
    description:
      "Report SQLite rows whose stored type disagrees with the column's declared type",
    flags: this.drizzleCommandFlags.extend({
      print: z
        .boolean()
        .describe(
          "Print the statements instead of running them, for a remote database (`wrangler d1 execute --remote --command`).",
        )
        .optional(),
    }),
    handler: async ({ flags, root }) => {
      await this.migrationsService.doctor({
        root,
        provider: flags.provider,
        print: flags.print,
      });
    },
  });

  /**
   * Parent command for database operations.
   */
  public readonly db = $command({
    name: "db",
    description: "Database management commands",
    children: [
      this.migrations,
      this.baseline,
      this.push,
      this.studio,
      this.doctor,
    ],
    handler: async ({ help }) => {
      help();
    },
  });

  // --- Public & protected delegators -----------------------------------------------------------------------------

  public async runDrizzleKitCommand(options: {
    root: string;
    command: string;
    commandFlags?: string;
    provider?: string;
    dialect?: "sqlite" | "postgresql";
    logMessage: (providerName: string, dialect: string) => string;
  }): Promise<void> {
    return this.migrationsService.runDrizzleKitCommand(options);
  }

  public async prepareDrizzleConfig(options: {
    kit: any;
    provider: DatabaseProvider;
    providerName: string;
    providerUrl: string;
    providerDriver: string;
    dialect: string;
    entry: string;
    rootDir: string;
    command?: string;
  }): Promise<string> {
    return this.runner.prepareDrizzleConfig(options);
  }

  public generateEntitiesJs(
    entry: AppEntry,
    dialect: "sqlite" | "postgresql",
    models: string[] = [],
    withoutSchema = false,
  ): string {
    return this.runner.generateEntitiesJs(
      entry,
      dialect,
      models,
      withoutSchema,
    );
  }

  protected findRepositoryProvider(
    alepha: Alepha,
  ): RepositoryProvider | undefined {
    return this.runner.findRepositoryProvider(alepha);
  }

  protected requireDatabase(
    alepha: Alepha,
    action: string,
  ): RepositoryProvider {
    return this.runner.requireDatabase(alepha, action);
  }

  protected quoteShellArg(value: string): string {
    return this.runner.quoteShellArg(value);
  }

  protected async prepareDrizzleOrmResolution(
    rootDir: string,
  ): Promise<{ nodePath: string; hookUrl: string }> {
    return this.runner.prepareDrizzleOrmResolution(rootDir);
  }

  protected async findUnmatchedCustomMigrations(
    rootDir: string,
  ): Promise<string[]> {
    return this.safety.findUnmatchedCustomMigrations(rootDir);
  }

  protected async resolveMigrationSqlPath(
    migrationsDir: string,
    entry: string,
  ): Promise<string | null> {
    return this.safety.resolveMigrationSqlPath(migrationsDir, entry);
  }

  protected async stripPublicSchemaFromMigrations(
    migrationsDir: string,
  ): Promise<void> {
    return this.migrationsService.stripPublicSchemaFromMigrations(
      migrationsDir,
    );
  }

  protected async formatGeneratedMigrations(
    rootDir: string,
    migrationsDir: string,
    entries: string[],
  ): Promise<void> {
    return this.migrationsService.formatGeneratedMigrations(
      rootDir,
      migrationsDir,
      entries,
    );
  }

  protected async assertNoDestructiveMigrations(
    migrationsDir: string,
    files: string[],
  ): Promise<void> {
    return this.safety.assertNoDestructiveMigrations(migrationsDir, files);
  }

  protected async findDestructiveMigrations(
    migrationsDir: string,
    entries: string[],
  ): Promise<string[]> {
    return this.safety.findDestructiveMigrations(migrationsDir, entries);
  }

  protected async archiveMigrations(migrationsDir: string): Promise<string[]> {
    return this.migrationsService.archiveMigrations(migrationsDir);
  }

  protected async migrationsLayout(
    migrationDir: string,
  ): Promise<"v1" | "legacy" | "none"> {
    return this.migrationsService.migrationsLayout(migrationDir);
  }

  protected async resolveLastSnapshot(migrationDir: string): Promise<any> {
    return this.migrationsService.resolveLastSnapshot(migrationDir);
  }
}
