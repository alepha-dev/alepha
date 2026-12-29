import { randomBytes } from "node:crypto";

import { $inject, $store } from "alepha";
import { CommandError } from "alepha/command";
import { $logger } from "alepha/logger";
import type { DrizzleKitProvider, SqliteTypeAuditService } from "alepha/orm";
import { FileSystemProvider } from "alepha/system";

import { configuredDialects, dbOptions } from "../atoms/dbOptions.ts";
import { AppEntryProvider } from "../providers/AppEntryProvider.ts";
import { AlephaCliUtils } from "./AlephaCliUtils.ts";
import { DrizzleKitRunner } from "./DrizzleKitRunner.ts";
import { MigrationSafetyChecker } from "./MigrationSafetyChecker.ts";
import { OxcConfigService } from "./OxcConfigService.ts";
import { ViteUtils } from "./ViteUtils.ts";

/**
 * Orchestrates database migration checks, generation, baselining, schema push,
 * studio, and SQLite type audits for `alepha db`.
 *
 * Layer 2 orchestrator in the `alepha db` DAG: composes {@link DrizzleKitRunner}
 * and {@link MigrationSafetyChecker} without circular dependencies.
 */
export class DbMigrationService {
  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly oxcConfig = $inject(OxcConfigService);
  protected readonly entryProvider = $inject(AppEntryProvider);
  protected readonly viteUtil = $inject(ViteUtils);
  protected readonly dbOptions = $store(dbOptions);
  protected readonly runner = $inject(DrizzleKitRunner);
  protected readonly safety = $inject(MigrationSafetyChecker);

  // --- Command handlers ------------------------------------------------------------------------------------------

  public async check(options: {
    root: string;
    provider?: string;
  }): Promise<void> {
    const rootDir = options.root;
    this.log.debug(`Using project root: ${rootDir}`);

    const entry = await this.entryProvider.getAppEntry(rootDir);
    const alepha = await this.utils.loadAlephaFromServerEntryFile({
      mode: "development",
      entry,
    });

    const repositoryProvider = this.runner.findRepositoryProvider(alepha);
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
    const destructive: Array<{ provider: string; offenders: string[] }> = [];
    const dialects = this.dialectsFor(options.provider);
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

        const migrationDir = this.fs.join(rootDir, "migrations", providerName);
        const entries = await this.fs.ls(migrationDir).catch(() => []);

        const offenders = await this.safety.findDestructiveMigrations(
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

        await this.runner.upgradeSnapshots(rootDir, dialect, migrationDir);
        let lastSnapshot = await this.resolveLastSnapshot(migrationDir);
        if (lastSnapshot?.type === "diff") {
          lastSnapshot = await this.reconstructSnapshot(
            drizzleKitProvider,
            dialect,
            migrationDir,
          );
        }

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

    const twins =
      dialects.length === 2 && this.keepsBothDialects()
        ? await this.safety.findUnmatchedCustomMigrations(rootDir)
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
  }

  public async create(options: {
    root: string;
    provider?: string;
    custom?: boolean;
    name?: string;
    hints?: string;
  }): Promise<void> {
    const parts: string[] = [];
    if (options.custom) parts.push(`--custom=1`);
    const name =
      options.name ??
      (options.custom ? `custom_${randomBytes(4).toString("hex")}` : undefined);
    if (name) parts.push(`--name=${this.runner.quoteShellArg(name)}`);
    if (options.hints) {
      parts.push(`--hints=${this.runner.quoteShellArg(options.hints)}`);
    }
    const commandFlags = parts.length > 0 ? parts.join(" ") : undefined;

    for (const dialect of this.dialectsFor(options.provider)) {
      await this.runDrizzleKitCommand({
        root: options.root,
        command: "generate",
        commandFlags,
        dialect,
        logMessage: (providerName, kind) =>
          `Generate '${providerName}' migrations (${kind}) ...`,
      });
    }
  }

  public async baselineCreate(options: {
    root: string;
    provider?: string;
  }): Promise<void> {
    const entry = await this.entryProvider.getAppEntry(options.root);
    const alepha = await this.utils.loadAlephaFromServerEntryFile({
      mode: "development",
      entry,
    });
    this.runner.requireDatabase(alepha, "baseline");

    const dialects = this.dialectsFor(options.provider);
    for (const dialect of dialects) {
      const providerName = this.folderOf(dialect);
      const migrationsDir = this.fs.join(
        options.root,
        "migrations",
        providerName,
      );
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
        root: options.root,
        command: "generate",
        commandFlags: "--name=baseline",
        dialect,
        logMessage: (providerName, kind) =>
          `Generate '${providerName}' baseline (${kind}) ...`,
      });
    }
  }

  public async baselineMark(options: {
    root: string;
    provider?: string;
  }): Promise<void> {
    const folder = this.providerFolder(options.provider);
    const entry = await this.entryProvider.getAppEntry(options.root);
    const alepha = await this.utils.loadAlephaFromServerEntryFile({
      mode: "production",
      entry,
    });
    const repositoryProvider = this.runner.requireDatabase(alepha, "baseline");

    const seen = new Set<string>();
    for (const primitive of repositoryProvider.getRepositories()) {
      const provider = primitive.provider;
      const providerName = provider.name;
      if (providerName === "" || seen.has(providerName)) continue;
      seen.add(providerName);
      if (folder && folder !== providerName) continue;

      if (provider.driver === "d1") {
        throw new CommandError(
          `'alepha db baseline mark' does not support Cloudflare D1: use 'alepha infra db baseline mark' instead, which drives the wrangler bookkeeping table directly.`,
        );
      }

      const migrationsFolder = this.fs.join(
        options.root,
        "migrations",
        providerName,
      );

      await provider.connect?.();
      try {
        await provider.markBaselineApplied(migrationsFolder);
      } finally {
        await provider.close?.();
      }
    }
  }

  public async push(options: {
    root: string;
    provider?: string;
    dryRun?: boolean;
  }): Promise<void> {
    const folder = this.providerFolder(options.provider);
    if (options.dryRun) {
      const entry = await this.entryProvider.getAppEntry(options.root);
      const alepha = await this.utils.loadAlephaFromServerEntryFile({
        mode: "development",
        entry,
      });

      const repositoryProvider = this.runner.requireDatabase(alepha, "push to");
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
      root: options.root,
      command: "push",
      provider: folder,
      logMessage: (providerName, dialect) =>
        `Push '${providerName}' schema (${dialect}) ...`,
    });
  }

  public async apply(options: {
    root: string;
    run: (task: {
      name: string;
      handler: () => Promise<void>;
    }) => Promise<unknown>;
  }): Promise<void> {
    const entry = await this.entryProvider.getAppEntry(options.root);

    await options.run({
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
  }

  public async studio(options: {
    root: string;
    provider?: string;
  }): Promise<void> {
    await this.runDrizzleKitCommand({
      root: options.root,
      command: "studio",
      provider: this.providerFolder(options.provider),
      logMessage: (providerName, dialect) =>
        `Launch Studio for '${providerName}' (${dialect}) ...`,
    });
  }

  public async doctor(options: {
    root: string;
    provider?: string;
    print?: boolean;
  }): Promise<void> {
    const folder = this.providerFolder(options.provider);
    const entry = await this.entryProvider.getAppEntry(options.root);
    const alepha = await this.utils.loadAlephaFromServerEntryFile({
      mode: "development",
      entry,
    });

    const repositoryProvider = this.runner.findRepositoryProvider(alepha);
    if (!repositoryProvider) {
      this.log.info("No database configured; nothing to audit.");
      return;
    }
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

      if (options.print) {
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
  }

  // --- Drizzle-kit orchestration ---------------------------------------------------------------------------------

  /**
   * Run a drizzle-kit command for all database providers in an Alepha instance.
   */
  public async runDrizzleKitCommand(options: {
    root: string;
    command: string;
    commandFlags?: string;
    provider?: string;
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

    const repositoryProvider = this.runner.requireDatabase(
      alepha,
      this.runner.drizzleActions[options.command] ?? "work with",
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

      if (options.provider && options.provider !== providerName) {
        this.log.debug(
          `Skipping provider '${providerName}' (filter: ${options.provider})`,
        );
        continue;
      }

      this.log.info("");
      this.log.info(options.logMessage(providerName, dialect));

      const drizzleConfigJsPath = await this.runner.prepareDrizzleConfig({
        kit: drizzleKitProvider,
        provider,
        providerName,
        providerUrl:
          dialect === ownDialect
            ? provider.url
            : this.runner.offlineUrl(dialect as "sqlite" | "postgresql"),
        providerDriver: dialect === ownDialect ? provider.driver : dialect,
        dialect,
        entry: this.fs.join(rootDir, entry.server),
        rootDir,
        command: options.command,
      });

      const migrationsDir = this.fs.join(rootDir, "migrations", providerName);
      const isGenerate = options.command === "generate";
      if (isGenerate) {
        await this.runner.upgradeSnapshots(
          rootDir,
          dialect as "postgresql" | "sqlite",
          migrationsDir,
        );
      }

      const before = isGenerate
        ? new Set(await this.fs.ls(migrationsDir).catch(() => []))
        : new Set<string>();

      const flags = options.commandFlags ? ` ${options.commandFlags}` : "";
      const drizzleKit = this.utils.resolveBin("drizzle-kit");
      const drizzleOrm = await this.runner.prepareDrizzleOrmResolution(rootDir);
      await this.runner.execDrizzleKit(
        `node "${drizzleKit}" ${options.command} --config="${drizzleConfigJsPath}"${flags}`,
        options.command,
        providerName,
        {
          global: true,
          env: {
            ALEPHA_CLI_IMPORT: "true",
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

      if (!isGenerate) {
        continue;
      }

      if (dialect === "postgresql") {
        await this.stripPublicSchemaFromMigrations(migrationsDir);
      }

      const after = await this.fs.ls(migrationsDir).catch(() => []);
      const created = after.filter((file) => !before.has(file));
      await this.formatGeneratedMigrations(rootDir, migrationsDir, created);
      await this.safety.assertNoDestructiveMigrations(migrationsDir, created);
    }
  }

  // --- Dialects & folder helpers ---------------------------------------------------------------------------------

  public dialectsFor(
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

  public configuredDialects(): Array<"sqlite" | "postgresql"> {
    return configuredDialects(this.dbOptions).map((it) =>
      it === "postgres" ? "postgresql" : "sqlite",
    );
  }

  public keepsBothDialects(): boolean {
    return this.configuredDialects().length === 2;
  }

  public providerFolder(provider: string | undefined): string | undefined {
    return provider ? this.folderOf(this.dialectsFor(provider)[0]) : undefined;
  }

  public folderOf(dialect: "sqlite" | "postgresql"): string {
    return dialect === "postgresql" ? "postgres" : "sqlite";
  }

  public async countMigrations(
    migrationsDir: string,
    entries?: string[],
  ): Promise<number> {
    let count = 0;
    for (const entry of entries ??
      (await this.fs.ls(migrationsDir).catch(() => []))) {
      if (await this.safety.resolveMigrationSqlPath(migrationsDir, entry)) {
        count++;
      }
    }
    return count;
  }

  /**
   * Remove `"public".` schema qualifiers from FK REFERENCES in SQL migration files.
   */
  public async stripPublicSchemaFromMigrations(
    migrationsDir: string,
  ): Promise<void> {
    const entries = await this.fs.ls(migrationsDir).catch(() => []);

    for (const entry of entries) {
      const sqlPath = await this.safety.resolveMigrationSqlPath(
        migrationsDir,
        entry,
      );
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
   */
  public async formatGeneratedMigrations(
    rootDir: string,
    migrationsDir: string,
    entries: string[],
  ): Promise<void> {
    if (entries.length === 0) {
      return;
    }

    const oxfmt = await this.utils.resolveToolBin("oxfmt", "oxfmt", rootDir);
    const paths = entries
      .map((entry) =>
        this.runner.quoteShellArg(this.fs.join(migrationsDir, entry)),
      )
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
   * Move a provider's migration files and snapshot metadata into `.archive/`.
   */
  public async archiveMigrations(migrationsDir: string): Promise<string[]> {
    const archiveDir = this.fs.join(migrationsDir, ".archive");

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
   */
  public async migrationsLayout(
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
   */
  public explainLegacyLayout(providerName: string): void {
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
   * The schema state at the leaf of a folder whose last snapshot is a diff.
   */
  public async reconstructSnapshot(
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
   * directory, across both v1 and pre-v1 layouts.
   */
  public async resolveLastSnapshot(migrationDir: string): Promise<any> {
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
}
