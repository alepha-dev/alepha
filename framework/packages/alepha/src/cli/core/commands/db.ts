import { randomBytes } from "node:crypto";
import { delimiter, dirname, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

import { type Alepha, $inject, $store, z } from "alepha";
import { $command, CommandError } from "alepha/command";
import { $logger } from "alepha/logger";
import type {
  DatabaseProvider,
  DrizzleKitProvider,
  RepositoryProvider,
  SqliteTypeAuditService,
} from "alepha/orm";
import { FileSystemProvider } from "alepha/system";

import { configuredDialects, dbOptions } from "../atoms/dbOptions.ts";
import {
  type AppEntry,
  AppEntryProvider,
} from "../providers/AppEntryProvider.ts";
import { AlephaCliUtils } from "../services/AlephaCliUtils.ts";
import { OxcConfigService } from "../services/OxcConfigService.ts";
import { ViteUtils } from "../services/ViteUtils.ts";

export class DbCommand {
  protected readonly drizzleCommandFlags = z.object({
    provider: z
      .text({
        description:
          "Migrations folder to target, 'sqlite' or 'postgres'. Migration commands cover both by default; apply, push and studio act on the database DATABASE_URL names.",
      })
      .optional(),
  });

  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly oxcConfig = $inject(OxcConfigService);
  protected readonly entryProvider = $inject(AppEntryProvider);
  protected readonly viteUtil = $inject(ViteUtils);
  protected readonly dbOptions = $store(dbOptions);

  /**
   * Check if database migrations are up to date.
   */
  protected readonly check = $command({
    name: "check",
    mode: true,
    description: "Check if migration files are up to date",
    flags: this.drizzleCommandFlags,
    handler: async ({ flags, root }) => {
      const rootDir = root;
      this.log.debug(`Using project root: ${rootDir}`);

      const entry = await this.entryProvider.getAppEntry(root);
      const alepha = await this.utils.loadAlephaFromServerEntryFile({
        mode: "development",
        entry,
      });

      // An app with no ORM has nothing to check, and saying so beats the
      // `Service not found: RepositoryProvider` stack trace this used to
      // throw. It also lets `alepha verify` run the check unconditionally:
      // gating it on a `migrations/` directory existing meant the one state
      // worth catching (entities declared, no migrations generated yet)
      // was the exact state that skipped the check.
      const repositoryProvider = this.findRepositoryProvider(alepha);
      if (!repositoryProvider) {
        this.log.info("No database configured; nothing to check.");
        return;
      }
      const drizzleKitProvider = alepha.inject<DrizzleKitProvider>(
        "alepha.orm.DrizzleKitProvider",
      );
      const accepted = new Set<string>([]);
      const drifted: Array<{
        provider: string;
        statements: string[];
        layout: "v1" | "legacy" | "none";
      }> = [];
      // Unexcused DROP TABLEs, across every migration already on disk. This
      // is a question about file CONTENT, not about drift, so it is asked
      // for every provider whether or not its schema has moved.
      const destructive: Array<{ provider: string; offenders: string[] }> = [];

      // Every folder `db.dialects` keeps, both by default (#Q3506): the
      // dialect the URL names, and the other one, whose model is rebuilt
      // offline (#Q3471). `--provider` narrows to one of them.
      const dialects = this.dialectsFor(flags.provider);
      // A folder with no migrations while its twin has history: an app that
      // predates the second dialect. One clear error, not a drift report
      // against an empty database.
      const missing: Array<{ provider: string; other: string }> = [];

      for (const primitive of repositoryProvider.getRepositories()) {
        const provider = primitive.provider;
        if (provider.name === "" || accepted.has(provider.name)) {
          continue;
        }
        accepted.add(provider.name);

        for (const dialect of dialects) {
          const providerName = this.folderOf(dialect);
          const otherName = this.folderOf(
            dialect === "postgresql" ? "sqlite" : "postgresql",
          );

          const migrationDir = this.fs.join(
            rootDir,
            "migrations",
            providerName,
          );
          const entries = await this.fs.ls(migrationDir).catch(() => []);

          // Before anything about drift. `generate` only ever scanned the
          // files it had just created, so a committed migration was read once
          // on one laptop and never again.
          const offenders = await this.findDestructiveMigrations(
            migrationDir,
            entries,
          );
          if (offenders.length > 0) {
            destructive.push({ provider: providerName, offenders });
          }

          if (
            this.keepsBothDialects() &&
            (await this.countMigrations(migrationDir, entries)) === 0 &&
            (await this.countMigrations(
              this.fs.join(rootDir, "migrations", otherName),
            )) > 0
          ) {
            missing.push({ provider: providerName, other: otherName });
            continue;
          }

          await this.upgradeSnapshots(rootDir, dialect, migrationDir);
          let lastSnapshot = await this.resolveLastSnapshot(migrationDir);
          // drizzle-kit writes a later Postgres snapshot as a diff of the one
          // before: the state is rebuilt from the whole folder (#Q3509).
          if (lastSnapshot?.type === "diff") {
            lastSnapshot = await this.reconstructSnapshot(
              drizzleKitProvider,
              dialect,
              migrationDir,
            );
          }

          // No snapshot is not "nothing to compare": it is a comparison
          // against an empty database, and `generateMigration` already does
          // exactly that when `prevSnapshot` is undefined. Skipping it here
          // meant a project with entities and zero migrations reported clean
          // and exited 0, so `alepha verify` passed on an app whose first
          // authenticated request would 500 with `DbTableNotFoundError`. An app
          // with no models still produces no statements, so a genuinely empty
          // provider stays green on the same code path.
          if (!lastSnapshot) {
            this.log.info(
              `No migrations recorded yet for '${providerName}'; comparing against an empty database.`,
            );
          }

          const { statements: migrationStatements } =
            await drizzleKitProvider.generateMigration(provider, lastSnapshot, {
              withoutSchema: true,
              dialect,
            });

          if (migrationStatements.length === 0) {
            this.log.info(`No changes detected for '${providerName}'.`);
            continue;
          }

          drifted.push({
            provider: providerName,
            statements: migrationStatements,
            layout: await this.migrationsLayout(migrationDir),
          });
        }
      }

      // A custom migration is both dialects, or says why not (#Q3506): an
      // empty twin would otherwise pass every check, and "both" would be in
      // name only.
      const twins =
        dialects.length === 2 && this.keepsBothDialects()
          ? await this.findUnmatchedCustomMigrations(rootDir)
          : [];

      for (const { provider: providerName, other } of missing) {
        this.log.info("");
        this.log.info(
          `No ${providerName}/ baseline: run 'alepha db baseline create --provider ${providerName}'.`,
        );
        this.log.info(
          `db.dialects in alepha.config.ts keeps migrations/sqlite and migrations/postgres; this one has ${other}/ history only. List only ${other} there if the app never runs ${providerName}.`,
        );
      }

      if (twins.length > 0) {
        this.log.info("");
        this.log.info(
          "Custom migrations with no SQL in the other dialect's folder:",
        );
        this.log.info("");
        for (const twin of twins) {
          this.log.info(`  ${twin}`);
        }
        this.log.info("");
        this.log.info(
          "Write the other dialect's SQL in its twin, or say why it needs none, in either file:",
        );
        this.log.info("");
        this.log.info("  -- alepha-sqlite-only: <why Postgres needs nothing>");
        this.log.info("  -- alepha-postgres-only: <why SQLite needs nothing>");
        this.log.info("");
      }

      // Report every destructive statement across ALL providers, then drift,
      // then fail once for whichever applies. Same reasoning as the drift
      // block below: a run that stops at the first provider makes the second
      // one's problem look like it appeared later.
      if (destructive.length > 0) {
        for (const { provider: providerName, offenders } of destructive) {
          this.log.info("");
          this.log.info(
            `DROP TABLE found in the migrations of '${providerName}':`,
          );
          this.log.info("");
          for (const offender of offenders) {
            this.log.info(offender);
          }
        }
        this.log.info("");
        this.log.info(
          "On Cloudflare D1, dropping a table that CASCADE children reference wipes those child rows silently.",
        );
        this.log.info(
          "If a drop is intentional, record why on the line above it:",
        );
        this.log.info("");
        this.log.info("  -- alepha-allow-drop-table: <why this drop is safe>");
        this.log.info("");
      }

      // Report drift across ALL providers before failing.
      if (drifted.length > 0) {
        for (const { provider: providerName, statements, layout } of drifted) {
          this.log.info("");
          this.log.info(`Detected migration statements for '${providerName}':`);
          this.log.info("");
          for (const stmt of statements) {
            this.log.info(stmt);
          }
          this.log.info("");
          this.log.info(`At least ${statements.length} change(s) detected.`);
          if (layout === "legacy") {
            this.explainLegacyLayout(providerName);
          }
        }
        this.log.info("");
        this.log.info(
          "Please, run 'alepha db migrations create' to update the migration files.",
        );
        this.log.info("");
      }

      // One throw, after both reports, so a run that has drifted AND holds a
      // destructive statement says both rather than hiding the second behind
      // whichever was checked first.
      const reasons: string[] = [];
      for (const { provider: providerName } of missing) {
        reasons.push(
          `no ${providerName}/ baseline: run alepha db baseline create --provider ${providerName}`,
        );
      }
      if (twins.length > 0) {
        reasons.push(
          `custom migration without its twin's SQL or an 'alepha-sqlite-only' / 'alepha-postgres-only' marker (${twins.length})`,
        );
      }
      if (destructive.length > 0) {
        reasons.push(
          `DROP TABLE without an 'alepha-allow-drop-table' marker (${destructive
            .map((d) => d.provider)
            .join(", ")})`,
        );
      }
      if (drifted.length > 0) {
        reasons.push(
          `migrations are not up to date (${drifted.map((d) => d.provider).join(", ")})`,
        );
      }
      if (reasons.length > 0) {
        throw new CommandError(`Database check failed: ${reasons.join("; ")}.`);
      }
    },
  });

  /**
   * Generate database migration files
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
          // `z.text()` caps at 255 characters by default, which is roughly two
          // hints, and drizzle-kit demands every ambiguity be resolved in a
          // single invocation, so a rewrite of one entity family already blows
          // past it. The flag carries a JSON document, not a label.
          size: "rich",
        })
        .optional(),
    }),
    handler: async ({ flags, root }) => {
      const parts: string[] = [];
      if (flags.custom) parts.push(`--custom=1`);
      // A custom migration is created in both folders, and its twin is found
      // by name (#Q3506): left to drizzle-kit, each run would pick its own.
      const name =
        flags.name ??
        (flags.custom ? `custom_${randomBytes(4).toString("hex")}` : undefined);
      // Both values travel through a shell string: a migration name with a
      // space, or a hint containing a quote, has to be quoted to survive.
      if (name) parts.push(`--name=${this.quoteShellArg(name)}`);
      if (flags.hints) {
        parts.push(`--hints=${this.quoteShellArg(flags.hints)}`);
      }
      const commandFlags = parts.length > 0 ? parts.join(" ") : undefined;

      // Every kept folder, in one run, whatever DATABASE_URL says (#Q3506): the
      // other dialect's model is built offline, so nothing connects.
      for (const dialect of this.dialectsFor(flags.provider)) {
        await this.runDrizzleKitCommand({
          root,
          command: "generate",
          commandFlags,
          dialect,
          logMessage: (providerName, kind) =>
            `Generate '${providerName}' migrations (${kind}) ...`,
        });
      }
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
      const entry = await this.entryProvider.getAppEntry(root);
      const alepha = await this.utils.loadAlephaFromServerEntryFile({
        mode: "development",
        entry,
      });
      this.requireDatabase(alepha, "baseline");

      // Per dialect, both by default (#Q3506): `--provider postgres` is how
      // an app that predates the second folder gets its first baseline. A
      // folder with nothing to archive simply gets its baseline.
      const dialects = this.dialectsFor(flags.provider);
      for (const dialect of dialects) {
        const providerName = this.folderOf(dialect);
        const migrationsDir = this.fs.join(root, "migrations", providerName);
        if ((await this.countMigrations(migrationsDir)) === 0) {
          continue;
        }
        const archived = await this.archiveMigrations(migrationsDir);
        this.log.info(
          `Archived ${archived.length} migration(s) for '${providerName}' into .archive/`,
        );
      }

      for (const dialect of dialects) {
        await this.runDrizzleKitCommand({
          root,
          command: "generate",
          commandFlags: "--name=baseline",
          dialect,
          logMessage: (providerName, kind) =>
            `Generate '${providerName}' baseline (${kind}) ...`,
        });
      }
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
      const folder = this.providerFolder(flags.provider);
      const entry = await this.entryProvider.getAppEntry(root);
      const alepha = await this.utils.loadAlephaFromServerEntryFile({
        mode: "production",
        entry,
      });
      const repositoryProvider = this.requireDatabase(alepha, "baseline");

      const seen = new Set<string>();
      for (const primitive of repositoryProvider.getRepositories()) {
        const provider = primitive.provider;
        const providerName = provider.name;
        if (providerName === "" || seen.has(providerName)) continue;
        seen.add(providerName);
        if (folder && folder !== providerName) continue;

        // Cloudflare D1 doesn't go through drizzle's migrator at all: its
        // deploy path keys off a filename-based bookkeeping table driven by
        // `D1MigrationsService.baseline` (alepha/cli/infra-lib), which needs the
        // project/env naming that only the `platform` command tree
        // can resolve. Redirect here rather than let `markBaselineApplied`
        // fall through to `runMigrator`'s generic "driver not supported"
        // error, which would wrongly suggest the capability doesn't exist.
        if (provider.driver === "d1") {
          throw new CommandError(
            `'alepha db baseline mark' does not support Cloudflare D1: use 'alepha infra db baseline mark' instead, which drives the wrangler bookkeeping table directly.`,
          );
        }

        const migrationsFolder = this.fs.join(root, "migrations", providerName);

        // `loadAlephaFromServerEntryFile` never calls `alepha.start()` (it
        // sets `ALEPHA_CLI_IMPORT`, which short-circuits `run(alepha)`
        // before the lifecycle starts), so no provider's `start` hook has
        // opened a connection yet. Open and close it explicitly here,
        // mirroring `push --dry-run` below.
        await provider.connect?.();
        try {
          await provider.markBaselineApplied(migrationsFolder);
        } finally {
          await provider.close?.();
        }
      }
    },
  });

  /**
   * Push database schema changes directly to the database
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
      const folder = this.providerFolder(flags.provider);
      if (flags.dryRun) {
        const entry = await this.entryProvider.getAppEntry(root);
        const alepha = await this.utils.loadAlephaFromServerEntryFile({
          mode: "development",
          entry,
        });

        const repositoryProvider = this.requireDatabase(alepha, "push to");
        const drizzleKitProvider = alepha.inject<DrizzleKitProvider>(
          "alepha.orm.DrizzleKitProvider",
        );
        const accepted = new Set<string>([]);

        for (const primitive of repositoryProvider.getRepositories()) {
          const provider = primitive.provider;
          const providerName = provider.name;

          if (accepted.has(providerName)) continue;
          accepted.add(providerName);

          if (folder && folder !== providerName) continue;

          this.log.info("");
          this.log.info(
            `Dry run for '${providerName}' (${provider.dialect}) ...`,
          );

          await provider.connect?.();

          try {
            const result = await drizzleKitProvider.dryRunPush(provider);

            if (result.statements.length === 0) {
              this.log.info("No changes detected.");
            } else {
              if (result.hasDataLoss) {
                this.log.warn("WARNING: These changes would cause data loss!");
                for (const warning of result.warnings) {
                  this.log.warn(`  ${warning}`);
                }
              }

              this.log.info("");
              this.log.info(
                `${result.statements.length} statement(s) would be executed:`,
              );
              this.log.info("");
              for (const stmt of result.statements) {
                this.log.info(stmt);
              }
            }
          } finally {
            await provider.close?.();
          }
        }
        return;
      }

      await this.runDrizzleKitCommand({
        root,
        command: "push",
        provider: folder,
        logMessage: (providerName, dialect) =>
          `Push '${providerName}' schema (${dialect}) ...`,
      });
    },
  });

  /**
   * Apply pending database migrations
   */
  protected readonly apply = $command({
    name: "apply",
    mode: true,
    description: "Apply pending migrations to the database",
    // No `--provider`: the app boots whole and migrates every provider on
    // start, so a filter here would be accepted and ignored.
    handler: async ({ root, run }) => {
      const entry = await this.entryProvider.getAppEntry(root);

      await run({
        // The app is always booted in production mode below (the documented
        // behaviour of `db apply`); the label used to claim "development".
        name: "db migrate (production)",
        handler: async () => {
          process.env.MIGRATE = "true";

          const alepha = await this.viteUtil.runAlepha({
            entry,
            mode: "production",
          });

          await alepha.start();
        },
      });
    },
  });

  /**
   * Launch Drizzle Studio database browser
   */
  protected readonly studio = $command({
    name: "studio",
    mode: true,
    description: "Launch Drizzle Studio database browser",
    flags: this.drizzleCommandFlags,
    handler: async ({ root, flags }) => {
      await this.runDrizzleKitCommand({
        root,
        command: "studio",
        provider: this.providerFolder(flags.provider),
        logMessage: (providerName, dialect) =>
          `Launch Studio for '${providerName}' (${dialect}) ...`,
      });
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
   *
   * `migrations check` compares the schema to the entities and never looks at
   * a row. This is the other half: a SQLite table that is not `STRICT` stores
   * a wrong-typed value verbatim, and one text row in an integer column sorts
   * ahead of the whole table (quest #1672). Runs against the configured
   * database; `--print` emits the statements instead, for a database this
   * machine cannot reach.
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
      const folder = this.providerFolder(flags.provider);
      const entry = await this.entryProvider.getAppEntry(root);
      const alepha = await this.utils.loadAlephaFromServerEntryFile({
        mode: "development",
        entry,
      });

      const repositoryProvider = this.findRepositoryProvider(alepha);
      if (!repositoryProvider) {
        this.log.info("No database configured; nothing to audit.");
        return;
      }
      // By stable id, like `DrizzleKitProvider` above: the user's container comes
      // from Vite's module graph, so its classes are not the CLI's objects.
      const audit = alepha.inject<SqliteTypeAuditService>(
        "alepha.orm.SqliteTypeAuditService",
      );

      const seen = new Set<string>();
      const drifted: string[] = [];
      for (const repository of repositoryProvider.getRepositories()) {
        const provider = repository.provider;
        if (seen.has(provider.name)) {
          continue;
        }
        seen.add(provider.name);
        if (folder && folder !== provider.name) {
          continue;
        }
        if (provider.dialect !== "sqlite") {
          this.log.info(
            `${provider.name}: ${provider.dialect} rejects a wrong-typed value at the wire; nothing to audit.`,
          );
          continue;
        }

        if (flags.print) {
          for (const statement of audit.plan(provider)) {
            this.log.info(`-- ${statement.table}\n${statement.sql};`);
          }
          continue;
        }

        for (const it of await audit.audit(provider)) {
          const found = Object.entries(it.found)
            .map(([storage, rows]) => `${rows} ${storage}`)
            .join(", ");
          drifted.push(
            `${provider.name}: ${it.table}.${it.column} is ${it.declared} but holds ${found}`,
          );
        }
      }

      for (const line of drifted) {
        this.log.error(line);
      }
      if (drifted.length > 0) {
        throw new CommandError(
          `${drifted.length} column(s) hold values of the wrong storage class. Every sort and comparison on them is wrong until the rows are converted (e.g. CAST(unixepoch(col, 'subsec') * 1000 AS INTEGER) for an ISO date in an integer column).`,
        );
      }
      this.log.info("Every stored value matches its column's type.");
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

  /**
   * Run the drizzle-kit child, turning a non-zero exit into a
   * {@link CommandError}.
   *
   * Everything drizzle-kit has to say it has already said on its own stdout by
   * the time this throws, so the only thing left to add is which command failed
   * against which provider - and, above all, not a stack through the CLI's
   * internals for a tool exiting 1 on the user's schema.
   */
  protected async execDrizzleKit(
    command: string,
    drizzleCommand: string,
    providerName: string,
    options: Parameters<AlephaCliUtils["exec"]>[1],
  ): Promise<void> {
    try {
      await this.utils.exec(command, options);
    } catch (error) {
      throw new CommandError(
        `drizzle-kit '${drizzleCommand}' failed for '${providerName}'. Its output is above.`,
        { cause: error },
      );
    }
  }

  /**
   * drizzle-kit's command names, as the sentence in {@link requireDatabase}
   * needs to read them.
   */
  protected readonly drizzleActions: Record<string, string> = {
    generate: "generate migrations for",
    push: "push to",
    studio: "browse",
    migrate: "migrate",
  };

  /**
   * The ORM entry point every database command works through, or `undefined`
   * when this project simply has no database.
   *
   * Resolved by name rather than by class, so its absence can only be observed
   * by trying; anything that is not "this app has no ORM" is rethrown, because
   * a container that failed to build a provider it *does* declare is a real
   * bug and must keep its stack.
   */
  protected findRepositoryProvider(
    alepha: Alepha,
  ): RepositoryProvider | undefined {
    try {
      return alepha.inject<RepositoryProvider>("alepha.orm.RepositoryProvider");
    } catch (error) {
      if (!/Service not found/i.test((error as Error)?.message ?? "")) {
        throw error;
      }
      return undefined;
    }
  }

  /**
   * The same lookup, for the commands that cannot do their job without one.
   *
   * The split is deliberate. `migrations check` asks a question, and "no
   * database" is a valid answer to it, so it says so and exits 0 - which is
   * what lets `alepha verify` run the check unconditionally. `push`,
   * `generate`, `studio` and `baseline` are instructions, and carrying one out
   * against nothing is not success; reporting it as such is the silent-no-op
   * shape this codebase keeps paying for.
   *
   * Either way the user must not meet `Service not found: DrizzleKitProvider`,
   * which names an internal of a container they never wrote.
   *
   * @param action - fills "there is nothing to ___", so phrase it as something
   *   that sentence can take: `"baseline"`, `"push to"`.
   */
  protected requireDatabase(
    alepha: Alepha,
    action: string,
  ): RepositoryProvider {
    const repositoryProvider = this.findRepositoryProvider(alepha);
    if (!repositoryProvider) {
      throw new CommandError(
        `No database configured, so there is nothing to ${action}. Import 'AlephaOrm' into your module and declare an $entity to give this project one.`,
      );
    }
    return repositoryProvider;
  }

  /**
   * The URL a drizzle-kit config names for a dialect the app does not run
   * on. `generate` never opens it: it diffs the entities against the
   * snapshots in the migrations folder.
   */
  protected offlineUrl(dialect: "sqlite" | "postgresql"): string {
    return dialect === "postgresql"
      ? "postgres://offline:offline@127.0.0.1:5432/offline"
      : ":memory:";
  }

  /**
   * Single-quote a value for a command string.
   *
   * The string is split by the shell provider's parser, which toggles on
   * quotes and knows no backslash escape: an apostrophe is written as a
   * double-quoted `'` between two single-quoted halves.
   */
  protected quoteShellArg(value: string): string {
    return `'${value.replace(/'/g, `'"'"'`)}'`;
  }

  /**
   * Run a drizzle-kit command for all database providers in an Alepha instance.
   */
  public async runDrizzleKitCommand(options: {
    root: string;
    command: string;
    commandFlags?: string;
    provider?: string;
    /**
     * Generate for this dialect instead of the provider's own (#Q3471).
     * Only `generate` accepts another dialect: drizzle-kit reads the
     * snapshots on disk and never connects, so a SQLite app gets its
     * Postgres migrations with no Postgres. Its folder is
     * `migrations/postgres` (or `migrations/sqlite`).
     */
    dialect?: "sqlite" | "postgresql";
    logMessage: (providerName: string, dialect: string) => string;
  }): Promise<void> {
    const rootDir = options.root;

    this.log.debug(`Using project root: ${rootDir}`);

    const entry = await this.entryProvider.getAppEntry(rootDir);
    const alepha = await this.utils.loadAlephaFromServerEntryFile({
      mode: "development",
      entry,
    });

    const repositoryProvider = this.requireDatabase(
      alepha,
      // Not `options.command`: those are drizzle-kit's names, and a user who
      // typed `alepha db migrations create` should not be told that
      // 'generate' has nothing to run against.
      this.drizzleActions[options.command] ?? "work with",
    );
    const drizzleKitProvider = alepha.inject<DrizzleKitProvider>(
      "alepha.orm.DrizzleKitProvider",
    );
    const accepted = new Set<string>([]);

    for (const primitive of repositoryProvider.getRepositories()) {
      const provider = primitive.provider;
      const ownDialect = provider.dialect;
      const dialect = options.dialect ?? ownDialect;
      if (dialect !== ownDialect && options.command !== "generate") {
        throw new CommandError(
          `drizzle-kit '${options.command}' talks to the database DATABASE_URL names, a ${ownDialect} one: only 'generate' runs for another dialect.`,
        );
      }
      const providerName =
        dialect === ownDialect
          ? provider.name
          : dialect === "postgresql"
            ? "postgres"
            : "sqlite";

      if (providerName === "") {
        continue;
      }

      if (accepted.has(providerName)) {
        continue;
      }
      accepted.add(providerName);

      // Skip if provider filter is set and doesn't match
      if (options.provider && options.provider !== providerName) {
        this.log.debug(
          `Skipping provider '${providerName}' (filter: ${options.provider})`,
        );
        continue;
      }

      this.log.info("");
      this.log.info(options.logMessage(providerName, dialect));

      const drizzleConfigJsPath = await this.prepareDrizzleConfig({
        kit: drizzleKitProvider,
        provider,
        providerName,
        // The URL getter runs for the provider's own dialect only: another
        // dialect's generate never connects, and a Postgres getter throws
        // without a DATABASE_URL.
        providerUrl:
          dialect === ownDialect
            ? provider.url
            : this.offlineUrl(dialect as "sqlite" | "postgresql"),
        providerDriver: dialect === ownDialect ? provider.driver : dialect,
        dialect,
        entry: this.fs.join(rootDir, entry.server),
        rootDir,
        command: options.command,
      });

      const migrationsDir = this.fs.join(rootDir, "migrations", providerName);
      const isGenerate = options.command === "generate";
      if (isGenerate) {
        await this.upgradeSnapshots(
          rootDir,
          dialect as "postgresql" | "sqlite",
          migrationsDir,
        );
      }

      // Snapshot the directory so the destructive-migration guard below only
      // inspects files THIS run created, not the whole applied history.
      const before = isGenerate
        ? new Set(await this.fs.ls(migrationsDir).catch(() => []))
        : new Set<string>();

      const flags = options.commandFlags ? ` ${options.commandFlags}` : "";
      // drizzle-kit ships embedded in `alepha`: resolve and run it from
      // alepha's own install, so the project never declares it.
      // `global: true` because the command starts with `node` (a system
      // binary): without it, exec tries to resolve `node` as a
      // node_modules bin and fails.
      const drizzleKit = this.utils.resolveBin("drizzle-kit");
      const drizzleOrm = await this.prepareDrizzleOrmResolution(rootDir);
      // The child's failure is a command failure, not a crash. drizzle-kit
      // streams its own diagnostic first ("unable to open database file",
      // "unexpected unique index ... with expression value"), and a plain
      // `AlephaError` from `exec` reaches the `ready` hook unrecognised, so
      // the user's answer arrived under "Alepha failed to start" with seven
      // frames of `alepha/dist` on top of it. `CommandError` is what
      // `CliProvider.reportFailure` renders as the reason and an exit code.
      await this.execDrizzleKit(
        `node "${drizzleKit}" ${options.command} --config="${drizzleConfigJsPath}"${flags}`,
        options.command,
        providerName,
        {
          global: true,
          env: {
            ALEPHA_CLI_IMPORT: "true",
            NODE_PATH: drizzleOrm.nodePath,
            // No TypeScript loader: the entities module loads the app through
            // Vite (see generateEntitiesJs), which transforms it.
            NODE_OPTIONS: [
              process.env.NODE_OPTIONS,
              `--import "${drizzleOrm.hookUrl}"`,
            ]
              .filter(Boolean)
              .join(" "),
          },
        },
      );

      if (!isGenerate) {
        continue;
      }

      // Post-process generated SQL: strip explicit "public". schema qualifiers
      // from FK REFERENCES so migration files stay truly schema-free.
      // search_path handles resolution at runtime.
      if (dialect === "postgresql") {
        await this.stripPublicSchemaFromMigrations(migrationsDir);
      }

      const after = await this.fs.ls(migrationsDir).catch(() => []);
      const created = after.filter((file) => !before.has(file));
      await this.formatGeneratedMigrations(rootDir, migrationsDir, created);
      await this.assertNoDestructiveMigrations(migrationsDir, created);
    }
  }

  /**
   * Teach the drizzle-kit child process where `drizzle-orm` is.
   *
   * Both ship embedded in `alepha`'s own `dependencies`, and drizzle-kit
   * imports `drizzle-orm/version` and `drizzle-orm/_relations` at runtime
   * without declaring either as a dependency or a peer. It gets away with it
   * only when the installer happens to hoist both to the same
   * `node_modules/` (true in this monorepo, and true under npm, which is why
   * this went unnoticed). Yarn and pnpm nest `drizzle-orm` under
   * `node_modules/alepha/` instead (it carries a dozen optional peers, so
   * they give it a virtual instance), leaving drizzle-kit at the top level
   * unable to see it. `alepha db migrations create` then dies with
   * `Cannot find module 'drizzle-orm/_relations'` in every freshly installed
   * project.
   *
   * It takes both mechanisms, because drizzle-kit reaches for the package
   * down two different paths:
   *
   * - `NODE_PATH` covers the CJS `require` its ESM bundle still makes
   *   through `createRequire`.
   * - the resolve hook covers `await import(...)`, which the ESM resolver
   *   handles and which ignores `NODE_PATH` entirely.
   *
   * Fixing it here rather than adding `drizzle-orm` to the generated
   * `package.json` keeps the promise the scaffold makes: one dependency, and
   * the toolchain is alepha's business, not the project's.
   */
  protected async prepareDrizzleOrmResolution(
    rootDir: string,
  ): Promise<{ nodePath: string; hookUrl: string }> {
    const pkgDir = this.utils.resolvePackageDir("drizzle-orm");

    // Resolving subpaths against the package's own manifest walks up from
    // inside `drizzle-orm`, so its `exports` map is honoured and the copy
    // found is the one alepha shipped.
    const manifestUrl = pathToFileURL(
      this.fs.join(pkgDir, "package.json"),
    ).href;

    const hookPath = await this.utils.writeConfigFile(
      "drizzle-orm-resolver.mjs",
      `// Generated by 'alepha db'. See DbCommand.prepareDrizzleOrmResolution.
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

// Node 22.15+ / 23.5+. On older runtimes there is nothing to install, and
// drizzle-kit still works wherever the installer hoisted both packages
// together.
if (typeof registerHooks === "function") {
  const ownRequire = createRequire(${JSON.stringify(manifestUrl)});

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier !== "drizzle-orm" && !specifier.startsWith("drizzle-orm/")) {
        return nextResolve(specifier, context);
      }
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        // Resolved here rather than by re-delegating with a different
        // parentURL: CJS require derives the parent from the requiring
        // module and ignores the one in the context.
        try {
          return {
            url: pathToFileURL(ownRequire.resolve(specifier)).href,
            shortCircuit: true,
          };
        } catch {
          throw error;
        }
      }
    },
  });
}
`,
      rootDir,
    );

    return {
      // Prepended, never replaced: a NODE_PATH the user set is theirs.
      nodePath: [dirname(pkgDir), process.env.NODE_PATH]
        .filter(Boolean)
        .join(delimiter),
      hookUrl: pathToFileURL(hookPath).href,
    };
  }

  /**
   * The dialects a migrations command covers: those `db.dialects` lists in
   * `alepha.config.ts`, both when it lists none (#Q3506), or the one
   * `--provider` names. `d1` and `hyperdrive` name their dialect's folder,
   * since D1 runs `sqlite/` and Hyperdrive `postgres/`. A `--provider` the
   * config leaves out is refused: its folder is not kept.
   */
  protected dialectsFor(
    provider: string | undefined,
  ): Array<"sqlite" | "postgresql"> {
    const configured = this.configuredDialects();
    if (!provider) {
      return configured;
    }
    let dialect: "sqlite" | "postgresql";
    if (provider === "sqlite" || provider === "d1") {
      dialect = "sqlite";
    } else if (
      provider === "postgres" ||
      provider === "postgresql" ||
      provider === "hyperdrive"
    ) {
      dialect = "postgresql";
    } else {
      throw new CommandError(
        `Unknown --provider '${provider}'. Use 'sqlite' or 'postgres', or leave it out for both.`,
      );
    }
    if (!configured.includes(dialect)) {
      throw new CommandError(
        `--provider '${provider}' names the ${this.folderOf(dialect)} dialect, which db.dialects in alepha.config.ts does not list (${configured.map((it) => this.folderOf(it)).join(", ")}). Add it there to keep migrations/${this.folderOf(dialect)}.`,
      );
    }
    return [dialect];
  }

  /**
   * The dialects `db.dialects` lists in `alepha.config.ts`, both by default,
   * spelled as drizzle-kit names them.
   */
  protected configuredDialects(): Array<"sqlite" | "postgresql"> {
    return configuredDialects(this.dbOptions).map((it) =>
      it === "postgres" ? "postgresql" : "sqlite",
    );
  }

  /**
   * Whether the app keeps both dialects, the only case where a folder must
   * have a twin and a custom migration both SQLs.
   */
  protected keepsBothDialects(): boolean {
    return this.configuredDialects().length === 2;
  }

  /**
   * The migrations folder `--provider` names, read as {@link dialectsFor}
   * reads it, so every `db` command accepts and refuses the same values.
   * `undefined` with no flag.
   */
  protected providerFolder(provider: string | undefined): string | undefined {
    return provider ? this.folderOf(this.dialectsFor(provider)[0]) : undefined;
  }

  /**
   * The migrations folder of a dialect: `sqlite` or `postgres`.
   */
  protected folderOf(dialect: "sqlite" | "postgresql"): string {
    return dialect === "postgresql" ? "postgres" : "sqlite";
  }

  /**
   * How many migrations a folder holds (the `.archive/` of a baseline
   * excluded).
   */
  protected async countMigrations(
    migrationsDir: string,
    entries?: string[],
  ): Promise<number> {
    let count = 0;
    for (const entry of entries ??
      (await this.fs.ls(migrationsDir).catch(() => []))) {
      if (await this.resolveMigrationSqlPath(migrationsDir, entry)) {
        count++;
      }
    }
    return count;
  }

  /**
   * Custom migrations (`migrations create --custom`) whose SQL exists in one
   * folder and not in the other, with no marker saying why.
   *
   * A custom migration is created in both folders under the same name, and
   * drizzle-kit leaves both empty. Writing the SQLite one and forgetting the
   * Postgres one would pass `check` (custom SQL changes no snapshot), so the
   * twin is compared here: matched by the name after the timestamp, empty
   * when nothing but comments and breakpoints is left. `-- alepha-sqlite-only:
   * <why>` or `-- alepha-postgres-only: <why>`, in either file, accepts it.
   */
  protected async findUnmatchedCustomMigrations(
    rootDir: string,
  ): Promise<string[]> {
    const read = async (folder: string) => {
      const dir = this.fs.join(rootDir, "migrations", folder);
      const found = new Map<string, { entry: string; sql: string }>();
      for (const entry of await this.fs.ls(dir).catch(() => [])) {
        const sqlPath = await this.resolveMigrationSqlPath(dir, entry);
        if (!sqlPath) continue;
        const sql = await this.fs.readTextFile(sqlPath);
        if (!sql.includes(DbCommand.CUSTOM_MIGRATION_HEADER)) continue;
        const name = entry.replace(/\.sql$/, "").replace(/^\d+_/, "");
        found.set(name, { entry, sql });
      }
      return found;
    };
    const isEmpty = (sql: string | undefined) =>
      sql === undefined ||
      sql
        .split("\n")
        .map((line) => line.replace(/--> statement-breakpoint/g, "").trim())
        .filter((line) => line !== "" && !line.startsWith("--")).length === 0;
    const marked = (...sqls: Array<string | undefined>) =>
      sqls.some(
        (sql) =>
          sql !== undefined &&
          /--\s*alepha-(sqlite|postgres)-only:\s*\S/.test(sql),
      );

    const sqlite = await read("sqlite");
    const postgres = await read("postgres");
    const offenders: string[] = [];
    for (const name of new Set([...sqlite.keys(), ...postgres.keys()])) {
      const a = sqlite.get(name);
      const b = postgres.get(name);
      if (isEmpty(a?.sql) === isEmpty(b?.sql)) continue;
      if (marked(a?.sql, b?.sql)) continue;
      const written = isEmpty(a?.sql)
        ? `postgres/${b!.entry}`
        : `sqlite/${a!.entry}`;
      const empty = isEmpty(a?.sql)
        ? a
          ? `sqlite/${a.entry} is empty`
          : "sqlite/ has no twin"
        : b
          ? `postgres/${b.entry} is empty`
          : "postgres/ has no twin";
      offenders.push(`${written}: ${empty}`);
    }
    return offenders;
  }

  /**
   * The comment drizzle-kit writes at the top of a `--custom` migration.
   */
  public static readonly CUSTOM_MIGRATION_HEADER =
    "Custom SQL migration file, put your code below!";

  /**
   * Resolve a migrations-directory entry to the actual `.sql` file it
   * represents, across both drizzle-kit layouts:
   *
   * - pre-v1: the entry itself IS the SQL file (`<name>.sql`).
   * - v1: the entry is a folder holding `migration.sql`
   *   (`<tag>/migration.sql`): drizzle-kit v1 never produces a flat file.
   *
   * Returns `null` for anything that isn't a migration under either layout
   * (e.g. `meta/`, `.archive/`), so callers can skip it without guessing.
   *
   * Shared by `assertNoDestructiveMigrations` and
   * `stripPublicSchemaFromMigrations`: both used to filter on
   * `.endsWith(".sql")` alone, which matched nothing once `generate`
   * started producing v1's folder layout: the destructive-migration guard
   * (the only automated defence against the D1 cascade-wipe bomb) ran
   * clean on every v1 migration regardless of content, and the Postgres
   * `"public".` qualifier strip silently stopped running at all.
   */
  protected async resolveMigrationSqlPath(
    migrationsDir: string,
    entry: string,
  ): Promise<string | null> {
    if (entry.endsWith(".sql")) {
      return this.fs.join(migrationsDir, entry);
    }

    const nestedSqlPath = this.fs.join(migrationsDir, entry, "migration.sql");
    return (await this.fs.exists(nestedSqlPath)) ? nestedSqlPath : null;
  }

  /**
   * Remove `"public".` schema qualifiers from FK REFERENCES in SQL migration files.
   *
   * drizzle-kit generates `REFERENCES "public"."table"(...)` even for schema-free
   * models. This breaks when deploying to a non-public schema via search_path.
   */
  protected async stripPublicSchemaFromMigrations(
    migrationsDir: string,
  ): Promise<void> {
    const entries = await this.fs.ls(migrationsDir).catch(() => []);

    for (const entry of entries) {
      const sqlPath = await this.resolveMigrationSqlPath(migrationsDir, entry);
      if (!sqlPath) continue;

      const content = await this.fs.readTextFile(sqlPath);
      const sql = content;
      const cleaned = sql.replaceAll('"public".', "");

      if (cleaned !== sql) {
        await this.fs.writeFile(sqlPath, cleaned);
        this.log.debug(`Stripped "public". qualifiers from ${entry}`);
      }
    }
  }

  /**
   * Run oxfmt over the migration entries this run created.
   *
   * drizzle-kit writes `snapshot.json` with every array expanded, one element
   * per line, and oxfmt does not ignore `migrations/`. Left alone, the next
   * `alepha lint` rewrites the snapshot and leaves a diff on whichever
   * checkout happens to run it, unrelated to the work there. Formatting here
   * means the committed file is already the one lint agrees with.
   *
   * Only the new entries, never the whole folder: an older snapshot committed
   * raw is somebody else's diff. A formatter failure is a warning, not a
   * failed command, since the migration itself was generated and is valid.
   */
  protected async formatGeneratedMigrations(
    rootDir: string,
    migrationsDir: string,
    entries: string[],
  ): Promise<void> {
    if (entries.length === 0) {
      return;
    }

    const oxfmt = this.utils.resolveBin("oxfmt");
    const paths = entries
      .map((entry) => this.quoteShellArg(this.fs.join(migrationsDir, entry)))
      .join(" ");

    try {
      await this.oxcConfig.withFmtConfig(rootDir, async (configPath) => {
        await this.utils.exec(
          `node "${oxfmt}" -c "${configPath}" --disable-nested-config ${paths}`,
          {
            root: rootDir,
            global: true,
          },
        );
      });
    } catch (error) {
      this.log.warn(
        `Could not format the generated migration files, run 'alepha lint' before committing them: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Refuse a freshly generated migration that drops a table.
   *
   * Drizzle rebuilds a SQLite table by dropping and recreating it. On
   * Cloudflare D1 that is a data-loss bomb: D1 ignores `PRAGMA
   * foreign_keys=OFF`, so dropping a table that other tables reference with
   * `ON DELETE CASCADE` silently wipes every child row, with no error, on
   * deploy, in production.
   *
   * The generated file is left on disk on purpose: the point is to force a
   * human to read it.
   *
   * ⚠️ This is the generate-time half only, and it is not sufficient on its
   * own. It fires once, over files new since this run, on one developer's
   * laptop; `migrations check` runs the same scan over every file on every
   * `yarn v` and in CI. That matters twice over. Accepting a drop by keeping
   * the file used to silence the guard forever, with no record of the
   * decision anywhere, and a guard that only runs at one moment on one
   * machine has no second chance to notice it has stopped working, which
   * this one already did once (see `resolveMigrationSqlPath`).
   */
  protected async assertNoDestructiveMigrations(
    migrationsDir: string,
    files: string[],
  ): Promise<void> {
    const offenders = await this.findDestructiveMigrations(
      migrationsDir,
      files,
    );

    if (offenders.length === 0) {
      return;
    }

    throw new CommandError(
      [
        `Refusing to generate a destructive migration: DROP TABLE found in ${offenders.length} statement(s).`,
        "",
        ...offenders,
        "",
        "On Cloudflare D1, dropping a table that CASCADE children reference wipes those child rows silently.",
        "Review the generated file above. If the drop is NOT intentional, delete the file and adjust your schema",
        "(e.g. keep the column, or drop it in a hand-written migration).",
        "",
        "If it IS intentional, say so in the file, on the line above the statement:",
        "",
        "  -- alepha-allow-drop-table: <why this drop is safe here>",
        "",
        "Keeping the file without a marker no longer works: `alepha db migrations check` re-reads every",
        "migration on every run, so the reason has to be written down where the next reader finds it.",
      ].join("\n"),
    );
  }

  /**
   * The opt-out marker that lets a deliberate drop through.
   *
   * It has to carry a reason, and it has to sit in the comment block
   * directly above the statement it excuses:
   *
   * ```sql
   * -- alepha-allow-drop-table: rebuild of a table nothing references
   * DROP TABLE `sigil_rate_limits`;
   * ```
   *
   * Silence used to be how a drop was accepted: fail once at generate time,
   * keep the file, and the guard never spoke again because a re-run finds no
   * schema diff to regenerate. That left no record of the decision anywhere.
   * A marker moves the acceptance into the file, next to the statement,
   * where the next reader finds it.
   */
  protected readonly allowDropTableMarker =
    /^--\s*alepha-allow-drop-table\s*:\s*\S/i;

  /**
   * Extract the `DROP TABLE` statements a migration is NOT allowed to make:
   * skipping any that sit inside a `--` line comment, and any excused by an
   * {@link allowDropTableMarker} in the comment block directly above.
   *
   * "Directly above" means the unbroken run of `--` lines immediately
   * preceding the statement. A blank line or another statement ends that
   * run, so a marker that has drifted away from its statement stops
   * counting: it would otherwise go on excusing whatever ended up
   * underneath it, which is the failure mode this guard exists to prevent.
   *
   * The whole block is searched rather than only its last line, because a
   * marker plus a real reason does not fit on one line and wrapping it must
   * not silently disarm it. That is not hypothetical: it happened on the
   * first three files this rule was applied to.
   */
  protected findDropTableStatements(sql: string): string[] {
    const statements: string[] = [];
    let comments: string[] = [];

    for (const rawLine of sql.split(/\r?\n/)) {
      const line = rawLine.trim();

      if (line.startsWith("--")) {
        comments.push(line);
        continue;
      }
      if (line === "") {
        comments = [];
        continue;
      }

      // Drop the trailing comment so `DROP TABLE x; -- ...` still matches on
      // the statement itself and a commented-out tail can't add a false hit.
      const code = line.split("--")[0];

      if (
        /\bDROP\s+TABLE\b/i.test(code) &&
        !comments.some((comment) => this.allowDropTableMarker.test(comment))
      ) {
        statements.push(code.trim());
      }

      // A statement ends the block, so one marker excuses one statement.
      comments = [];
    }

    return statements;
  }

  /**
   * Every unexcused `DROP TABLE` across the given migration entries, as
   * ready-to-print `<entry>: <statement>` lines.
   *
   * Entries are top-level names from an `ls`, so both layouts work:
   * `resolveMigrationSqlPath` resolves a flat `.sql` file and a v1 folder
   * alike, and returns null for `meta/` and `.archive/`.
   */
  protected async findDestructiveMigrations(
    migrationsDir: string,
    entries: string[],
  ): Promise<string[]> {
    const offenders: string[] = [];

    for (const entry of entries) {
      const sqlPath = await this.resolveMigrationSqlPath(migrationsDir, entry);
      if (!sqlPath) continue;

      const content = await this.fs.readTextFile(sqlPath);
      const drops = this.findDropTableStatements(content);

      for (const drop of drops) {
        offenders.push(`  ${entry}: ${drop}`);
      }
    }

    return offenders;
  }

  /**
   * Move a provider's migration files and snapshot metadata into `.archive/`.
   *
   * Baselining rewrites history, so the previous files are preserved rather
   * than deleted: they remain the only record of how the schema was reached.
   * Refuses to run twice: a second baseline would overwrite the first archive
   * and lose that record silently.
   */
  protected async archiveMigrations(migrationsDir: string): Promise<string[]> {
    const archiveDir = this.fs.join(migrationsDir, ".archive");

    // `ls().catch(() => null)` rather than `exists()`: a migrations directory
    // that was only ever populated via nested `writeFile` calls (the normal
    // case, both on real disk and in tests) may have no directory entry of
    // its own, so an exact-path `exists()` lookup can miss it. `ls` already
    // has to resolve "does this directory have anything under it" to do its
    // job, so it is the reliable check for both a real project checked out
    // of git and `MemoryFileSystemProvider`.
    const archiveEntries = await this.fs
      .ls(archiveDir, { hidden: true })
      .catch(() => null);
    if (archiveEntries !== null) {
      throw new CommandError(
        `Archive '${archiveDir}' already exists. This project has been baselined before; remove or rename the archive to baseline again.`,
      );
    }

    const entries = await this.fs.ls(migrationsDir).catch(() => []);

    const sqlFiles = entries
      .map((f) => f.split("/").pop() as string)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    // drizzle-kit v1: one folder per migration, `<tag>/migration.sql`, no
    // flat `.sql` file anywhere. From this branch on, every project this
    // command touches is v1-native: a flat-only archive silently no-ops on
    // a first baseline (`sqlFiles.length === 0` returns `[]` without ever
    // creating `.archive/`), and `generate --name=baseline` then runs
    // against the still-present v1 history, producing an INCREMENTAL
    // migration mislabeled "baseline" instead of a true one.
    const v1Folders: string[] = [];
    for (const raw of entries) {
      const name = raw.split("/").pop() as string;
      if (name === "meta" || name.endsWith(".sql")) continue;
      const hasMigrationSql = await this.fs.exists(
        this.fs.join(migrationsDir, name, "migration.sql"),
      );
      if (hasMigrationSql) {
        v1Folders.push(name);
      }
    }
    v1Folders.sort();

    if (sqlFiles.length === 0 && v1Folders.length === 0) {
      return [];
    }

    // `writeFile` on a real filesystem does not create missing parent
    // directories (unlike the in-memory test double), so `.archive/` and
    // `.archive/meta/` must be created explicitly before the first write.
    await this.fs.mkdir(archiveDir, { recursive: true }).catch(() => null);

    for (const file of sqlFiles) {
      const content = await this.fs.readFile(this.fs.join(migrationsDir, file));
      await this.fs.writeFile(this.fs.join(archiveDir, file), String(content));
      await this.fs.rm(this.fs.join(migrationsDir, file));
    }

    const metaDir = this.fs.join(migrationsDir, "meta");
    const metaEntries = await this.fs.ls(metaDir).catch(() => []);
    if (metaEntries.length > 0) {
      await this.fs
        .mkdir(this.fs.join(archiveDir, "meta"), { recursive: true })
        .catch(() => null);
    }
    for (const entry of metaEntries) {
      const name = entry.split("/").pop() as string;
      const content = await this.fs.readFile(this.fs.join(metaDir, name));
      await this.fs.writeFile(
        this.fs.join(archiveDir, "meta", name),
        String(content),
      );
      await this.fs.rm(this.fs.join(metaDir, name));
    }

    // Move each v1 folder's files (migration.sql, snapshot.json, ...) one
    // file at a time, mirroring the flat-`.sql`/`meta` archiving above,
    // rather than a directory-level `mv`. `MemoryFileSystemProvider` only
    // tracks directories that were explicitly `mkdir`'d: every migration
    // folder in these tests (and every one `writeFile` alone can produce)
    // is registered purely through its nested file paths, so a directory
    // `mv` would find nothing to move.
    for (const tag of v1Folders) {
      const folderDir = this.fs.join(migrationsDir, tag);
      const archiveFolderDir = this.fs.join(archiveDir, tag);
      const folderEntries = await this.fs.ls(folderDir).catch(() => []);

      await this.fs
        .mkdir(archiveFolderDir, { recursive: true })
        .catch(() => null);

      for (const entry of folderEntries) {
        const name = entry.split("/").pop() as string;
        const content = await this.fs.readFile(this.fs.join(folderDir, name));
        await this.fs.writeFile(
          this.fs.join(archiveFolderDir, name),
          String(content),
        );
        await this.fs.rm(this.fs.join(folderDir, name));
      }

      await this.fs
        .rm(folderDir, { recursive: true, force: true })
        .catch(() => null);
    }

    return [...sqlFiles, ...v1Folders];
  }

  /**
   * Which on-disk layout a migrations folder uses.
   *
   * - `"v1"`: one directory per migration, each with its own `snapshot.json`.
   * - `"legacy"`: the pre-v1 shape: flat `NNNN_name.sql` plus a `meta/`
   *   directory holding `_journal.json` and numbered snapshots.
   * - `"none"`: nothing recorded yet.
   *
   * Worth distinguishing because drizzle v1 reads a legacy snapshot fine but
   * *emits* constraints differently from the version that wrote it: named
   * foreign keys, inline `UNIQUE`, no `NOT NULL` on an integer primary key. So
   * it derives a diff for tables nobody touched, and `check` reports drift that
   * looks exactly like a schema change. See {@link explainLegacyLayout}.
   */
  protected async migrationsLayout(
    migrationDir: string,
  ): Promise<"v1" | "legacy" | "none"> {
    const entries = await this.fs.ls(migrationDir).catch(() => []);
    for (const entry of entries) {
      const name = entry.split("/").pop() as string;
      if (name === "meta" || name === ".archive") continue;
      if (
        await this.fs.exists(this.fs.join(migrationDir, name, "snapshot.json"))
      ) {
        return "v1";
      }
    }
    const hasJournal = await this.fs.exists(
      this.fs.join(migrationDir, "meta", "_journal.json"),
    );
    return hasJournal ? "legacy" : "none";
  }

  /**
   * Say why a legacy folder is probably not the drift it looks like.
   *
   * Without this the operator sees a full table rebuild, `DROP TABLE` and
   * all, for entities they never edited, which on Cloudflare D1 is exactly
   * the shape that has already cost one production database.
   */
  protected explainLegacyLayout(providerName: string): void {
    this.log.info("");
    this.log.info(
      `The '${providerName}' migrations folder is in the pre-v1 layout (meta/_journal.json).`,
    );
    this.log.info(
      "Drizzle v1 emits constraints differently from the version that wrote those",
    );
    this.log.info(
      "snapshots, so some, possibly all, of the statements above are a change of",
    );
    this.log.info(
      "representation, not of schema. Compare them column by column before applying:",
    );
    this.log.info(
      "a rebuild goes through DROP TABLE, which on D1 cascades to child rows.",
    );
    this.log.info("");
    this.log.info("To resolve, upgrade the folder and collapse the history:");
    this.log.info("  npx drizzle-kit up --config=<generated config>");
    this.log.info("  alepha db baseline create");
    this.log.info("  alepha infra db baseline mark --env <env> --reset");
    this.log.info("");
  }

  /**
   * The Postgres snapshot format drizzle-kit writes and reads.
   */
  protected readonly postgresSnapshotVersion = 10;

  /**
   * Bring a Postgres migrations folder to drizzle-kit's current snapshot
   * format before reading it.
   *
   * drizzle-kit refuses to `reconstruct` or `generate` over a folder holding
   * an older format, and asks for `drizzle-kit up`, a command the project
   * never installed (it ships inside alepha). rc.6 moved Postgres from format
   * 9 to 10 (#Q4679), so every committed folder needs it once. The payload's
   * own `up` takes full states only, while later Postgres snapshots are
   * diffs, so the folder is upgraded by drizzle-kit's `up` command, which
   * rewrites the `snapshot.json` files in place and leaves the SQL alone.
   */
  protected async upgradeSnapshots(
    rootDir: string,
    dialect: "postgresql" | "sqlite",
    migrationDir: string,
  ): Promise<void> {
    if (dialect !== "postgresql") {
      return;
    }
    let stale = 0;
    for (const entry of await this.fs.ls(migrationDir).catch(() => [])) {
      const name = entry.split("/").pop() as string;
      const path = this.fs.join(migrationDir, name, "snapshot.json");
      if (!(await this.fs.exists(path))) continue;
      const { version } = JSON.parse(await this.fs.readTextFile(path));
      if (Number(version) < this.postgresSnapshotVersion) stale++;
    }
    if (stale === 0) {
      return;
    }

    const drizzleKit = this.utils.resolveBin("drizzle-kit");
    const drizzleOrm = await this.prepareDrizzleOrmResolution(rootDir);
    await this.execDrizzleKit(
      `node "${drizzleKit}" up --dialect postgresql --out "${migrationDir}"`,
      "up",
      "postgres",
      {
        global: true,
        env: {
          NODE_PATH: drizzleOrm.nodePath,
          NODE_OPTIONS: [
            process.env.NODE_OPTIONS,
            `--import "${drizzleOrm.hookUrl}"`,
          ]
            .filter(Boolean)
            .join(" "),
        },
      },
    );
    this.log.warn(
      `Upgraded ${stale} snapshot(s) in '${migrationDir}' to drizzle-kit's format ${this.postgresSnapshotVersion}. The SQL is unchanged: commit the snapshot.json files.`,
    );
  }

  /**
   * The schema state at the leaf of a folder whose last snapshot is a diff:
   * every migration's `snapshot.json`, handed to drizzle-kit's `reconstruct`
   * (Postgres writes later snapshots as diffs; SQLite never does).
   */
  protected async reconstructSnapshot(
    kitProvider: DrizzleKitProvider,
    dialect: "sqlite" | "postgresql",
    migrationDir: string,
  ): Promise<unknown> {
    const kit = kitProvider.importDrizzleKit(dialect);
    if (!kit.reconstruct) {
      throw new CommandError(
        `The last snapshot in '${migrationDir}' is a diff, and drizzle-kit's ${dialect} payload has no reconstruct to rebuild the state from.`,
      );
    }
    const files: Record<string, unknown> = {};
    for (const entry of await this.fs.ls(migrationDir).catch(() => [])) {
      const name = entry.split("/").pop() as string;
      if (name === "meta" || name === ".archive") continue;
      const path = this.fs.join(migrationDir, name, "snapshot.json");
      if (await this.fs.exists(path)) {
        files[name] = JSON.parse(await this.fs.readTextFile(path));
      }
    }
    return await kit.reconstruct(files);
  }

  /**
   * Locate the most recently recorded schema snapshot for a migrations
   * directory, across both layouts drizzle-kit has used:
   *
   * - pre-v1 (`meta/_journal.json` + `meta/<idx>_snapshot.json`): the format
   *   every migration in this repo was generated in before the v1 upgrade.
   * - v1 (one `<tag>/` folder per migration, each with its own
   *   `snapshot.json`, no journal at all): what `drizzle-kit generate`
   *   produces now. `drizzle-orm@1`'s own `readMigrationFiles` refuses to
   *   even look at the old layout: it throws telling the caller to run
   *   `drizzle-kit up`, so once a project's migrations are in the new
   *   layout, this method must be too, or `check` silently stops comparing
   *   anything.
   *
   * v1 folders are checked FIRST, journal second, not the other way
   * around. A project mid-upgrade (pre-v1 history on disk, then `alepha db
   * migrations create` run under v1) has both: a frozen `meta/_journal.json`
   * that v1's `generate` never touches again, and a v1 folder that is
   * unconditionally newer than anything the journal could describe the
   * moment it exists. Treating the journal as authoritative whenever it's
   * present (the previous behavior) would compare against the stale
   * pre-v1 snapshot even after a v1 migration made it obsolete, reporting
   * drift a migration already covers and risking a duplicate on `create`.
   * The journal is therefore only consulted when there are no v1 folders
   * at all, i.e. the project hasn't been touched by v1 yet.
   *
   * Returns `null` when nothing is recorded yet, so callers can tell that
   * apart from "found a snapshot" without inspecting shape.
   */
  protected async resolveLastSnapshot(migrationDir: string): Promise<any> {
    // v1 layout: folder names are timestamp-prefixed (YYYYMMDDHHMMSS_name),
    // so a plain string sort orders them chronologically: the same
    // assumption drizzle-kit's own folder scan relies on.
    const entries = await this.fs.ls(migrationDir).catch(() => []);
    const folders: string[] = [];
    for (const entry of entries) {
      const name = entry.split("/").pop() as string;
      if (name === "meta" || name === ".archive") continue;
      const hasSnapshot = await this.fs.exists(
        this.fs.join(migrationDir, name, "snapshot.json"),
      );
      if (hasSnapshot) {
        folders.push(name);
      }
    }

    if (folders.length > 0) {
      folders.sort();
      const lastFolder = folders[folders.length - 1];
      const snapshotBuffer = await this.fs.readTextFile(
        this.fs.join(migrationDir, lastFolder, "snapshot.json"),
      );
      return JSON.parse(snapshotBuffer);
    }

    // Pre-v1 layout, and only reached when no v1 folder exists.
    const journalBuffer = await this.fs
      .readTextFile(this.fs.join(migrationDir, "meta", "_journal.json"))
      .catch(() => null);

    if (!journalBuffer) {
      return null;
    }

    const journal = JSON.parse(journalBuffer);
    const lastMigration = journal.entries?.[journal.entries.length - 1];
    if (!lastMigration) {
      return null;
    }
    const snapshotBuffer = await this.fs.readTextFile(
      this.fs.join(
        migrationDir,
        "meta",
        `${String(lastMigration.idx).padStart(4, "0")}_snapshot.json`,
      ),
    );
    return JSON.parse(snapshotBuffer);
  }

  /**
   * Prepare Drizzle configuration files for a database provider.
   */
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
    // For migration generation, use schema-free models so the SQL output
    // doesn't contain hardcoded schema qualifiers (e.g. "myschema"."users").
    // The schema is applied at runtime via search_path.
    const withoutSchema = options.command === "generate";
    const dialect = options.dialect as "sqlite" | "postgresql";
    const crossDialect = dialect !== options.provider.dialect;
    const models = withoutSchema
      ? Object.keys(options.kit.getModelsForDialect(options.provider, dialect))
      : Object.keys(options.kit.getModels(options.provider));
    const entitiesJs = this.generateEntitiesJs(
      { root: options.rootDir, server: options.entry },
      dialect,
      models,
      withoutSchema,
    );

    const entitiesJsPath = await this.utils.writeConfigFile(
      "entities.js",
      entitiesJs,
      options.rootDir,
    );

    const config: Record<string, any> = {
      // drizzle-kit treats `schema` as a glob, and a backslash is an escape
      // character there rather than a separator. On Windows the path is
      // perfectly valid and the file is right where it says: the glob simply
      // matches nothing, so the generated migration comes out empty.
      schema: entitiesJsPath.replaceAll("\\", "/"),
      out: `./migrations/${options.providerName}`,
      dialect: options.dialect,
      dbCredentials: {
        url: options.providerUrl,
      },
    };

    // Use schema-specific migration table so multiple schemas sharing
    // the same database each track their own migration history.
    if (options.dialect === "postgresql") {
      config.migrations = {
        table: crossDialect
          ? `migrations_${process.env.POSTGRES_SCHEMA || "public"}`
          : options.provider.migrationsTable,
      };
    }

    // Schema filter is only needed for push/studio (introspection).
    // For generate, models are already schema-free.
    if (options.provider.schema && !withoutSchema && !crossDialect) {
      config.schemaFilter = options.provider.schema;
    }

    if (options.providerDriver === "d1") {
      config.driver = "d1-http";
    }

    if (options.dialect === "sqlite") {
      if (options.providerDriver === "d1") {
        // For D1, we need to fill D1 bindings in a way that drizzle-kit can use it, since D1 doesn't use a traditional connection URL
      } else {
        // Same normalisation as NodeSqliteProvider.connect(), through the
        // one DATABASE_URL parser: keep `:memory:` as is, and never join an
        // absolute path under the root. `path.join` concatenates even an
        // absolute second segment, so `sqlite:///var/lib/app.db` used to
        // push into `<root>/var/lib/...`.
        const { DatabaseUrlParser } = await import("alepha/orm");
        const parsed = new DatabaseUrlParser().parse(options.providerUrl);
        let url = parsed?.kind === "sqlite" ? parsed.path : options.providerUrl;
        if (url !== ":memory:" && url !== "" && !isAbsolute(url)) {
          url = this.fs.join(options.rootDir, url);
        }

        config.dbCredentials = {
          url,
        };
      }
    }

    const drizzleConfigJs = `export default ${JSON.stringify(config, null, 2)}`;

    return await this.utils.writeConfigFile(
      "drizzle.config.js",
      drizzleConfigJs,
      options.rootDir,
    );
  }

  // ===========================================
  // Drizzle ORM & Kit Utilities
  // ===========================================

  /**
   * Generate JavaScript code for Drizzle entities export.
   *
   * With a `dialect`, the models are built for that dialect
   * (`getModelsForDialect`) instead of the provider's own.
   *
   * drizzle-kit imports this module natively, in a process of its own. The
   * module loads the app through {@link ViteUtils.runAlepha}, the same path
   * `migrations check` and the CLI itself take, rather than importing the
   * entry with plain Node: that used to fail on anything only Vite
   * understands in the server's import graph (an `?raw` asset, a CSS import),
   * so `create` broke on apps that `check` passed.
   *
   * `dialect` is the dialect to build (#Q3471): the provider's own, or the
   * other one, whose model the matching builder replays from the same
   * entities with no connection.
   *
   * The ORM services are found BY NAME, as `check` and `create` find them in
   * the CLI's own process, never by a class object. In an installed project
   * `alepha` lives in `node_modules` and Vite SSR externalizes the app's
   * imports of it, while `importFromAppGraph("alepha/orm")` evaluates the
   * module itself: a second copy, whose `Repository` none of the app's
   * repositories is an instance of. Through that copy `services(Repository)`
   * found nothing, and its `DrizzleKitProvider` built a parallel ORM holding
   * `alepha_sequences` alone, so every saas scaffold froze a one-table
   * migration (#Q2641). In the monorepo `alepha` is source and inlined, so
   * class identity held there and no workspace app could show it.
   */
  public generateEntitiesJs(
    entry: AppEntry,
    dialect: "sqlite" | "postgresql",
    models: string[] = [],
    withoutSchema = false,
  ): string {
    const getModelsCall = withoutSchema
      ? `kit.getModelsForDialect(provider, ${JSON.stringify(dialect)})`
      : "kit.getModels(provider)";

    // Interpolated as JSON, not into bare quotes: the entry holds filesystem
    // paths, and one containing a quote or a
    // backslash (every Windows path contains backslashes) produces a module
    // that does not parse, or worse, one that parses as something else.
    const appEntry = JSON.stringify({ root: entry.root, server: entry.server });

    return `
import { Alepha } from "alepha";
import { ViteUtils } from "alepha/cli";

const vite = Alepha.create().inject(ViteUtils);
let models;
try {
  const alepha = await vite.runAlepha({ entry: ${appEntry}, mode: "development" });
  const kit = alepha.inject("alepha.orm.DrizzleKitProvider");
  // The app's one DatabaseProvider, whatever its dialect: every repository
  // holds it. The dialect to generate is the argument above, never the
  // provider's name, so a SQLite app's child builds its Postgres model.
  const provider = alepha
    .inject("alepha.orm.RepositoryProvider")
    .getRepositories()[0]?.provider;
  models = provider ? ${getModelsCall} : {};
} finally {
  await vite.close();
}

${models.map((it: string) => `export const ${it} = models["${it}"];`).join("\n")}

`.trim();
  }
}
