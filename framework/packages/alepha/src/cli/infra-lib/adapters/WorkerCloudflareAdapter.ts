import { $inject, Alepha, AlephaError } from "alepha";
import { BuildCloudflareTask, BuildManifestReader } from "alepha/cli";
import type { RunnerMethod } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import type { CloudflareQueue } from "../schemas/cloudflare.ts";
import {
  type EnvironmentOptions,
  environmentOptionsSchema,
} from "../schemas/environmentOptions.ts";
import {
  type CloudflareDeployAssets,
  CloudflareDeployClient,
} from "../services/CloudflareDeployClient.ts";
import { CloudflareProvisionClient } from "../services/CloudflareProvisionClient.ts";
import {
  type D1MigrationTransport,
  D1MigrationsService,
} from "../services/D1MigrationsService.ts";
import { DurableObjectLifecycle } from "../services/DurableObjectLifecycle.ts";
import { PostgresMigrationsService } from "../services/PostgresMigrationsService.ts";
import { PostgresUrlReader } from "../services/PostgresUrlReader.ts";
import {
  WranglerBundleAssembler,
  type WranglerConfig,
} from "../services/WranglerBundleAssembler.ts";
import {
  InfraAdapter,
  type InfraContext,
  type InfraState,
} from "./InfraAdapter.ts";

/**
 * The credential one deploy runs under.
 *
 * ⚠️ **Per deploy, not per process.** Every field comes from the host row,
 * opened at the moment of use. There is deliberately no way to fill this from
 * the environment: `CLOUDFLARE_ACCOUNT_ID` inside Lore's Worker is Lore's OWN
 * account, so an environment fallback would deploy a user's artifact, and
 * create their database, in the operator's account.
 */
export interface WorkerCloudflareCredential {
  apiToken: string;
  accountId: string;
  jurisdiction?: "eu" | "us" | "fedramp";
}

/**
 * A `InfraAdapter` a Cloudflare Worker can bundle.
 *
 * ## ⚠️ Nothing here may need Node
 *
 * This is the adapter the `workerd` entry of `alepha/cli/infra-lib`
 * registers, so it shells out to nothing and imports no Node API: the
 * credential is handed to it and its files come through `FileSystemProvider`.
 * `CloudflareAdapter` extends it with what only a laptop or CI has: wrangler
 * for the login, the shell for the non-prebuilt build, `.env.<env>` for the
 * secrets.
 *
 * Composed from three pieces:
 * `CloudflareProvisionClient` makes the resources, `CloudflareDeployClient`
 * uploads the Worker, `D1MigrationsService` runs the migrations. This class is
 * the order they go in.
 *
 * ## ⚠️ The order is folio #F1209, and it is the whole of `provision`
 *
 * A packed `wrangler.jsonc` carries **no** `d1_databases`, no `r2_buckets` and
 * no `vars`, deliberately: a build must not freeze a production database id
 * into stored bytes. So provisioning runs FIRST and the ids it obtains are what
 * `build` regenerates the config from. Skipping that and uploading the packed
 * config produces a Worker whose `DATABASE_URL` is absent - `alepha/orm` then
 * binds `NodeSqliteProvider`, `isServerless()` answers `":memory:"` before the
 * "DATABASE_URL is required" throw, and the only thing that saves it is
 * `await import("node:sqlite")` failing on workerd. Loud, but by one step.
 *
 * The ids travel on `BuildTaskContext.env` rather than through `process.env`,
 * which is #288's other half: two deploys share an isolate, and a global that
 * is saved and restored around a call is a race the second deploy wins.
 */
export class WorkerCloudflareAdapter extends InfraAdapter<EnvironmentOptions> {
  protected readonly manifestReader = $inject(BuildManifestReader);
  /**
   * The same display name as `CloudflareAdapter`, the Node shell over this
   * class: to an operator both deploy to Cloudflare, and which one ran is a
   * question of runtime.
   */
  static readonly id = "cloudflare";
  /**
   * `domain` only: the account, the jurisdiction and the bindings come from
   * the host's credential, never from a config file.
   */
  static readonly options = environmentOptionsSchema;

  override readonly serverless = true;
  override readonly cloudflareResources = true;

  public static readonly SUPPORTED_CONFIG_KEYS =
    WranglerBundleAssembler.SUPPORTED_CONFIG_KEYS;

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly buildTask = $inject(BuildCloudflareTask);
  protected readonly durableObjectLifecycle = $inject(DurableObjectLifecycle);
  protected readonly migrations = $inject(D1MigrationsService);
  protected readonly postgresMigrations = $inject(PostgresMigrationsService);
  protected readonly assembler = $inject(WranglerBundleAssembler);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * The credential for the deploy currently running.
   *
   * ⚠️ Set by the runner immediately before `up()` and never read from
   * anywhere else. It is instance state on a service, which is only safe
   * because a deploy owns its adapter instance: the runner injects a
   * transient, it does not share one between overlapping deploys.
   */
  protected credential?: WorkerCloudflareCredential;

  /**
   * What `provision` obtained, for `build` to regenerate the config from.
   */
  protected provisioned: Record<string, string> = {};

  public use(credential: WorkerCloudflareCredential): this {
    this.credential = credential;
    this.provisioned = {};
    this.provisionedResources = {};
    return this;
  }

  /**
   * Ensure `credential` is active on this adapter, preserving `provisioned`
   * and `provisionedResources` when the account and jurisdiction match the
   * current credential (so multi-step CLI `orchestrator.up()` runs keep the
   * ids `provision()` recorded across `build`, `migrate`, and `deploy`, #Q5475).
   */
  protected ensureCredential(credential: WorkerCloudflareCredential): void {
    const same =
      this.credential?.accountId === credential.accountId &&
      this.credential?.jurisdiction === credential.jurisdiction;
    if (same) {
      this.credential = credential;
      return;
    }
    this.use(credential);
  }

  /**
   * What the deployed Worker reads as its environment.
   *
   * ⚠️ **Uploaded WITH the script**, as `secret_text` bindings in the same
   * `PUT`, which is why {@link InfraAdapter.secrets} stays the inherited
   * no-op here: a deploy is ONE Worker version, first deploy included, and
   * the build never runs against the previous secret set. The CLI's
   * `CloudflareAdapter` hands its secrets to this same upload (#Q2612); see
   * the note in `InfraOrchestrator.up()`.
   *
   * ⚠️ A secret left out of the set is NOT removed: Cloudflare carries secret
   * bindings over from the previous version (measured 2026-10-11).
   *
   * ⚠️ Never logged, never put in a progress line, never returned. The values
   * exist on this instance for the length of one deploy.
   */
  public withSecrets(secrets: Record<string, string>): this {
    this.appSecrets = secrets;
    return this;
  }

  /**
   * The migration dialects the build keeps, from its manifest's `dialects`
   * (`db.dialects` in `alepha.config.ts`). Undefined when the build recorded
   * none, which keeps both.
   */
  protected async keptDialects(
    ctx: InfraContext<EnvironmentOptions>,
  ): Promise<Array<"sqlite" | "postgres"> | undefined> {
    const manifest = await this.manifestReader.readOptional(
      this.fs.join(ctx.root, "manifest.json"),
    );
    return manifest?.dialects;
  }

  /**
   * That the app keeps migrations for the database this copy is about to
   * get, before anything is provisioned: D1 runs `migrations/sqlite`,
   * Hyperdrive `migrations/postgres`.
   */
  protected async assertDialectKept(
    ctx: InfraContext<EnvironmentOptions>,
    dialect: "sqlite" | "postgres",
  ): Promise<void> {
    const kept = await this.keptDialects(ctx);
    if (!kept || kept.includes(dialect)) {
      return;
    }
    const database =
      dialect === "sqlite" ? "D1 (SQLite)" : "Postgres through Hyperdrive";
    const fix =
      dialect === "sqlite"
        ? "Give this copy a Postgres DATABASE_URL"
        : "Leave the Postgres DATABASE_URL out of this copy's secrets to get D1";
    throw new AlephaError(
      `This copy would run on ${database}, and db.dialects in alepha.config.ts lists ${kept.join(", ")} only: the app keeps no ${dialect} migrations. ${fix}, or add "${dialect}" to db.dialects. Nothing was provisioned.`,
    );
  }

  /**
   * That the artifact carries `migrations/postgres/` before anything is
   * provisioned (#Q3509). A build made before both folders existed would
   * provision Hyperdrive, migrate nothing and fail every request behind a
   * green deploy.
   */
  protected async assertPostgresMigrations(
    ctx: InfraContext<EnvironmentOptions>,
  ): Promise<void> {
    const migrations = await this.postgresMigrations.discover(
      this.fs.join(ctx.root, "migrations", "postgres"),
    );
    if (migrations.length === 0) {
      throw new AlephaError(
        "This copy runs on Postgres (its DATABASE_URL), and this build carries no migrations/postgres/: it was made before every app kept both folders. Run 'alepha db baseline create --provider postgres', push a new build, and deploy that one. Nothing was provisioned.",
      );
    }
  }

  /**
   * The instance's Postgres `DATABASE_URL`, when configured (`postgres:` or
   * `postgresql:`): the database is then Postgres through Hyperdrive instead
   * of D1. Undefined otherwise.
   *
   * `CloudflareAdapter` overrides this to read `.env.<env>` / `process.env`.
   */
  protected async postgresUrl(
    _ctx?: InfraContext<EnvironmentOptions>,
  ): Promise<string | undefined> {
    const url = this.appSecrets.DATABASE_URL;
    if (!url) {
      return undefined;
    }
    const { DatabaseUrlParser } = await import("alepha/orm");
    return new DatabaseUrlParser().isPostgres(url) ? url : undefined;
  }

  /**
   * Whether this environment targets external Postgres (via Hyperdrive)
   * instead of D1.
   */
  protected async isPostgres(
    ctx?: InfraContext<EnvironmentOptions>,
  ): Promise<boolean> {
    return Boolean(await this.postgresUrl(ctx));
  }

  /**
   * Optional Postgres schema name for Hyperdrive / Postgres migrations.
   */
  protected async postgresSchema(
    _ctx?: InfraContext<EnvironmentOptions>,
  ): Promise<string | undefined> {
    return this.appSecrets.POSTGRES_SCHEMA;
  }

  /**
   * Whether `ensureHyperdrive` may adopt an existing config by name when no
   * `knownId` was supplied. Lent credentials (`WorkerCloudflareAdapter`) keep
   * this `false`; the developer's own CLI account (`CloudflareAdapter`)
   * overrides it to `true`.
   */
  protected adoptHyperdriveByName(): boolean {
    return false;
  }

  /**
   * Conventional dead-letter queue name paired with a job queue.
   */
  protected dlqName(queueName: string): string {
    return `${queueName}-dlq`;
  }

  /**
   * What the previous deploy of this copy recorded it provisioned
   * ({@link provisionedResources}), so `provision` checks each resource by
   * its id instead of listing the account (#Q3386).
   *
   * ⚠️ **A hint, never a fact.** Each id is checked against Cloudflare and
   * used only when the resource it names still exists under the expected
   * name; a deleted one falls back to the listing and is recreated.
   */
  public withKnownResources(
    known: Pick<
      WorkerCloudflareAdapter["provisionedResources"],
      "d1" | "kv" | "hyperdrive"
    >,
  ): this {
    this.knownResources = known;
    return this;
  }

  protected knownResources: Pick<
    WorkerCloudflareAdapter["provisionedResources"],
    "d1" | "kv" | "hyperdrive"
  > = {};

  /**
   * The set {@link withSecrets} was given, empty until it is called.
   */
  protected appSecrets: Record<string, string> = {};

  /**
   * The environment the prebuilt config build sees: the provisioned ids,
   * plus the copy's `TRACING_SAMPLE_RATIO` when it sets one. Nothing else
   * of the copy's set: a secret has no business in `wrangler.jsonc`.
   */
  protected buildEnv(): Record<string, string> {
    const ratio = this.appSecrets.TRACING_SAMPLE_RATIO;
    return ratio === undefined || ratio === ""
      ? this.provisioned
      : { ...this.provisioned, TRACING_SAMPLE_RATIO: ratio };
  }

  protected get host(): WorkerCloudflareCredential {
    if (!this.credential) {
      throw new AlephaError(
        "This adapter has no Cloudflare credential. The runner has to call `use()` with the host's token and account id before driving a deploy; nothing here falls back to the environment.",
      );
    }
    return this.credential;
  }

  protected provisioner(): CloudflareProvisionClient {
    return new CloudflareProvisionClient(this.host);
  }

  protected deployer(): CloudflareDeployClient {
    // The clock travels in, because the client is a plain `new` with no
    // container of its own and the asset session carries a real deadline.
    return new CloudflareDeployClient({
      ...this.host,
      now: () => this.dateTime.nowMillis(),
    });
  }

  /**
   * Nothing to do, and that is the point.
   *
   * On a laptop this is `wrangler whoami`, a round trip that proves a cached
   * login is still good. Here the credential arrived with the deploy request,
   * so the only thing to check is that one was supplied - and the first real
   * call answers 401 if it is wrong, which is a better error than a probe's.
   */
  async authenticate(
    _ctx?: InfraContext<EnvironmentOptions>,
    _run?: RunnerMethod,
  ): Promise<void> {
    void this.host;
  }

  /**
   * Create what the app binds, and remember the ids.
   *
   * ⚠️ **Concurrently.** Each resource is its own list-then-create against its
   * own API, and none reads what another produced, so running them one after
   * the other only added their latencies: 4 s of a first deploy were a
   * D1 then an R2 that could have been one wait. Handed to `run` as an array,
   * which the CLI's `Runner` and Lore's `DeployRunner.runner` both run in
   * parallel while still logging one line per resource.
   */
  override async provision(
    ctx: InfraContext<EnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    const api = this.provisioner();
    const tasks: Array<{ name: string; handler: () => Promise<void> }> = [];

    const postgres = ctx.resources.hasDatabase
      ? await this.postgresUrl(ctx)
      : undefined;
    if (ctx.resources.hasDatabase) {
      await this.assertDialectKept(ctx, postgres ? "postgres" : "sqlite");
    }
    if (postgres) {
      await this.assertPostgresMigrations(ctx);
      // A Postgres instance (#Q3510): a Hyperdrive config instead of a D1
      // database, PATCHed with the instance's URL on every deploy (a rotated
      // password cannot be detected) and caching off.
      const name = ctx.naming.hyperdrive();
      const pgSchema = await this.postgresSchema(ctx);
      tasks.push({
        name: `provision hyperdrive (${name})`,
        handler: async () => {
          const config = await api.ensureHyperdrive(name, postgres, {
            knownId:
              this.knownResources.hyperdrive?.name === name
                ? this.knownResources.hyperdrive.id
                : undefined,
            adoptByName: this.adoptHyperdriveByName(),
          });
          // What `BuildCloudflareTask.enhanceHyperdrive` binds; it writes
          // `DATABASE_URL=hyperdrive://HYPERDRIVE` itself. The instance's
          // URL never reaches the Worker: Cloudflare holds it.
          this.provisioned.HYPERDRIVE_ID = config.id;
          if (pgSchema) {
            this.provisioned.POSTGRES_SCHEMA = pgSchema;
          }
          this.provisionedResources.hyperdrive = { name, id: config.id };
        },
      });
    } else if (ctx.resources.hasDatabase) {
      const name = ctx.naming.d1();
      tasks.push({
        name: `provision d1 (${name})`,
        handler: async () => {
          // `weur`, as the CLI: without a hint Cloudflare places it near
          // this Worker's colo, which may be anywhere (#Q2954).
          const database = await api.ensureD1(name, {
            locationHint: "weur",
            knownId:
              this.knownResources.d1?.name === name
                ? this.knownResources.d1.id
                : undefined,
          });
          // The shape `BuildCloudflareTask.enhanceD1` parses. It is a URL
          // rather than two variables because that is what the task reads and
          // what a node deploy sets.
          this.provisioned.DATABASE_URL = `d1://${name}:${database.uuid}`;
          this.provisionedResources.d1 = { name, id: database.uuid };
        },
      });
    }

    if (ctx.resources.hasBucket) {
      const name = ctx.naming.r2();
      tasks.push({
        name: `provision r2 (${name})`,
        handler: async () => {
          await api.ensureR2(name, { locationHint: "weur" });
          this.provisioned.R2_BUCKET_NAME = name;
          this.provisionedResources.r2 = name;
        },
      });
    }

    if (ctx.resources.hasKV) {
      const name = ctx.naming.kv(this.jurisdictionOf());
      tasks.push({
        name: `provision kv (${name})`,
        handler: async () => {
          const namespace = await api.ensureKV(name, {
            knownId:
              this.knownResources.kv?.name === name
                ? this.knownResources.kv.id
                : undefined,
          });
          if (this.jurisdictionOf()) {
            await this.warnGlobalLeftBehind(api, "kv", ctx.naming.kv());
          }
          this.provisioned.CLOUDFLARE_KV_NAME = name;
          this.provisioned.CLOUDFLARE_KV_ID = namespace.id;
          this.provisionedResources.kv = { name, id: namespace.id };
        },
      });
    }

    if (ctx.resources.hasQueue) {
      const name = ctx.naming.queue(this.jurisdictionOf());
      tasks.push({
        name: `provision queue (${name})`,
        handler: async () => {
          // The dead-letter queue is a real queue too, and a consumer that
          // names one Cloudflare does not have is refused at bind time.
          const dlq = this.dlqName(name);
          await Promise.all([api.ensureQueue(name), api.ensureQueue(dlq)]);
          if (this.jurisdictionOf()) {
            await this.warnGlobalLeftBehind(api, "queue", ctx.naming.queue());
          }
          this.provisioned.CLOUDFLARE_QUEUE_NAME = name;
          this.provisionedResources.queue = name;
          this.provisionedResources.dlq = dlq;
        },
      });
    }

    if (tasks.length > 0) {
      await run(tasks);
    }

    if (ctx.resources.hasAnalytics) {
      // Analytics Engine datasets are created on first write, so there is
      // nothing to provision - only a name to pass to the build.
      this.provisioned.CLOUDFLARE_ANALYTICS_DATASET = ctx.naming.analytics();
    }

    if (this.jurisdictionOf()) {
      this.provisioned.CLOUDFLARE_JURISDICTION =
        this.jurisdictionOf() as string;
    }
    if (ctx.options.domain) {
      this.provisioned.CLOUDFLARE_DOMAIN = ctx.options.domain;
    }
  }

  protected jurisdictionOf(): string | undefined {
    return this.credential?.jurisdiction;
  }

  /**
   * Names the global resource an environment left behind when it moved under
   * a jurisdiction.
   *
   * Under a jurisdiction the KV namespace and queue carry it as a suffix, so
   * the global one of the unsuffixed name is never reused, and it is not
   * migrated or deleted either: pre-v1, its data stays where it was. The
   * deploy says so rather than leave it to be found in the dashboard.
   */
  protected async warnGlobalLeftBehind(
    api: CloudflareProvisionClient,
    kind: "kv" | "queue",
    globalName: string,
  ): Promise<void> {
    const found =
      kind === "kv"
        ? (await api.listKV()).some((it) => it.title === globalName)
        : (await api.listQueues()).some((it) => it.queue_name === globalName);
    if (found) {
      this.log.warn(
        `The global ${kind === "kv" ? "KV namespace" : "queue"} '${globalName}' is left behind: under a jurisdiction this environment uses its own, suffixed one. Its data is not migrated; delete it by hand once it is no longer needed.`,
      );
    }
  }

  /**
   * Regenerate `wrangler.jsonc` and the Worker entry point against the ids
   * `provision` just obtained.
   *
   * Always prebuilt: Lore's Worker cannot run Vite, so the client always builds
   * elsewhere and this step only ever emits config.
   */
  async build(
    ctx: InfraContext<EnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    const manifestPath = this.fs.join(ctx.root, "manifest.json");
    const manifest = await this.manifestReader.read(manifestPath);

    await this.buildTask.run({
      // Never dereferenced in prebuilt mode: the task reads resources, crons
      // and containers from the manifest.
      alepha: null as unknown as Alepha,
      options: {
        // ⚠️ Declared, and there is no target any more. `BuildCloudflareTask`
        // is triggered by the presence of a workerd SLICE, because a
        // multi-slice build has no single target to name, and this path
        // regenerating `wrangler.jsonc` is a workerd build by definition.
        runtime: ["workerd"],
        runtimes: ["workerd"],
        // `.` because the artifact unpacked to the contents: there is no
        // `dist/` under the root to write `wrangler.jsonc` into.
        output: { dist: ".", public: "public" },
      },
      run,
      root: ctx.root,
      entry: { root: ctx.root, server: "" },
      hasClient: false,
      manifest,
      flags: { prebuilt: true },
      // ⚠️ The ids from `provision`, and ONLY those. `ctx.env` present means it
      // is the whole environment, so this build cannot inherit Lore's own
      // `DATABASE_URL` for a database it never provisioned. The one addition
      // is the copy's own `TRACING_SAMPLE_RATIO`, which turns Cloudflare
      // traces on or overrides the rate the artifact recorded (#Q3227).
      env: this.buildEnv(),
    });
  }

  override async migrate(
    ctx: InfraContext<EnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    if (!ctx.resources.hasDatabase) {
      this.migrationsApplied = 0;
      return;
    }
    const postgres = await this.postgresUrl(ctx);
    if (postgres) {
      // A Postgres instance (#Q3508): the artifact's migrations/postgres/,
      // read from the deploy's own filesystem and applied over a direct
      // connection. The URL is the instance's secret and is never logged.
      const target = new PostgresUrlReader().read(postgres).hostname;
      const schema = await this.postgresSchema(ctx);
      await run({
        name: `migrate postgres (${target})`,
        handler: async () => {
          this.migrationsApplied = await this.postgresMigrations.apply({
            url: postgres,
            schema,
            root: ctx.root,
          });
        },
      });
      return;
    }
    const name = ctx.naming.d1();
    await run({
      name: `migrate d1 (${name})`,
      handler: async () => {
        this.migrationsApplied = await this.migrations.apply(
          this.migrationTransport(),
          name,
          ctx.root,
          "migrations/sqlite",
        );
      },
    });
  }

  /**
   * The provisioner, answering the id `provision` already obtained instead of
   * listing every database of the account a second time.
   */
  protected migrationTransport(): D1MigrationTransport {
    const api = this.provisioner();
    const known = this.provisionedResources.d1;
    return {
      resolveD1Id: async (wanted) =>
        known?.name === wanted ? known.id : await api.resolveD1Id(wanted),
      d1Query: (databaseId, sql) => api.d1Query(databaseId, sql),
      d1Import: (databaseId, sql, options) =>
        api.d1Import(databaseId, sql, options),
    };
  }

  /**
   * The version the last upload produced, for the runner to record.
   *
   * ⚠️ On the instance rather than in the return value, because
   * `InfraAdapter.deploy` answers a URL and widening that signature would
   * touch every adapter for one caller's benefit.
   */
  public deployedVersionId?: string;

  /**
   * How many migrations, D1 or Postgres, this deploy applied: `0` for a build with no
   * database, unset until `migrate` ran. Read off the adapter by a deployer
   * that records it, so a rollback past this run knows whether it crosses a
   * schema change (#Q3479).
   */
  public migrationsApplied?: number;

  /**
   * What this deploy actually provisioned, by id where one exists.
   *
   * ## ⚠️ Recorded so a teardown can delete what Lore MADE
   *
   * The names are derived from `(project, env)` and are therefore
   * reproducible, which makes "recompute the name and delete it" the obvious
   * implementation and the wrong one: on a lent host that deletes whatever
   * currently bears the name, including a database somebody created before
   * Lore ever saw the account. `alepha infra down` may do that - it runs on
   * your own machine against your own account, at your own typing - but Lore
   * holds a credential lent for deploys, and must only ever remove what it can
   * show it created.
   *
   * A D1 database carries its uuid, which survives a rename and is what makes
   * the delete unambiguous. The rest are names, because Cloudflare identifies
   * them by name.
   */
  public provisionedResources: {
    worker?: string;
    d1?: { name: string; id: string };
    /**
     * The Hyperdrive config a Postgres instance binds (#Q3510). Its id is
     * what a later deploy updates and what teardown deletes; the database
     * behind it is the operator's and is never touched.
     */
    hyperdrive?: { name: string; id: string };
    r2?: string;
    kv?: { name: string; id: string };
    queue?: string;
    /**
     * The queue's dead-letter queue, which `provision` makes beside it.
     *
     * ⚠️ Recorded under its own key, never derived from `queue` at teardown:
     * what may be deleted is what a deploy wrote down, and until this existed
     * every teardown of a copy with a job queue left `<queue>-dlq` standing in
     * the host's account.
     */
    dlq?: string;
    /**
     * This copy runs a Durable Object namespace, because it uses `$websocket`.
     *
     * ⚠️ Not a resource of its own: it has no name and no delete, and the
     * forced Worker delete takes it. {@link teardownRecorded} reports it gone
     * with the Worker, which is what lets the caller strike it.
     */
    durableObjects?: boolean;
  } = {};

  /**
   * Upload the Worker.
   *
   * ⚠️ Reads the config `build` just wrote, and the config only. The packed
   * one is scratch; this one carries the bindings.
   */
  async deploy(
    ctx: InfraContext<EnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<string | undefined> {
    const worker = ctx.naming.worker();
    // ⚠️ `ctx.root` IS the build's contents. This adapter runs against an
    // UNPACKED artifact, and the archive root stopped being a `dist/` wrapper:
    // `public/`, `server/<runtime>/`, `index.<runtime>.js` and `manifest.json`
    // are all at the top.
    const distDir = ctx.root;
    const config = JSON.parse(
      await this.fs.readTextFile(this.fs.join(distDir, "wrangler.jsonc")),
    ) as WranglerConfig;

    this.durableObjectLifecycle.validate(config);
    // Before anything is uploaded, so a config this upload cannot honour
    // changes nothing at Cloudflare.
    this.assembler.refuseUnsupported(config);

    // Set by the upload step below and read after it, because `run` does not
    // carry a return value across both of its implementations - the CLI's
    // runner answers a string and Lore's shim answers the handler's value.
    let subdomainError: string | undefined;

    // ⚠️ Asked now, beside the upload, and awaited after it (#Q3385): the
    // account's workers.dev subdomain depends on nothing the deploy does, and
    // read after the upload it was one more round trip on the critical path.
    // `getSubdomain` never throws, so an unawaited failure cannot escape.
    const accountSubdomain = ctx.options.domain
      ? undefined
      : this.deployer().getSubdomain();

    // Recorded before the upload rather than after: a Worker that half-uploads
    // still exists at Cloudflare, and a teardown that cannot name it is how an
    // orphan becomes permanent.
    this.provisionedResources.worker = worker;
    if (
      ctx.resources.hasDurableObjects ||
      (config.durable_objects?.bindings?.length ?? 0) > 0
    ) {
      this.provisionedResources.durableObjects = true;
    }

    await run({
      name: `deploy worker (${worker})`,
      handler: async () => {
        const modules = await this.assembler.modules(distDir, config);
        // The fallback is the workerd slice's entry wrapper. In practice
        // `config.main` is always set (to `./main.cloudflare.js`), but a
        // default naming a file no build produces would be a trap: the
        // failure below is about a main_module nobody uploaded.
        const mainModule = this.assembler.moduleName(
          config.main ?? "index.workerd.js",
        );

        // ⚠️ A `main_module` naming no uploaded part is not a validation
        // error at Cloudflare. It answers `Uncaught SyntaxError: Invalid or
        // unexpected token at worker.js:1:2`, which names a file nobody
        // wrote and says nothing about the real mistake. Refusing here keeps
        // the failure legible and local.
        if (!modules.some((it) => it.name === mainModule)) {
          throw new AlephaError(
            `The deploy config names \`${mainModule}\` as its entry, but the upload carries ${modules
              .map((it) => `\`${it.name}\``)
              .join(", ")}. The entry must be one of the modules.`,
          );
        }

        // After the entry check, which is about code modules only. Each map
        // rides as its own `application/source-map` part, as wrangler sends
        // it, so Workers Logs, Tail Workers and Workers Issues show source
        // frames instead of bundled ones (#Q3061).
        modules.push(
          ...(await this.assembler.sourceMaps(distDir, modules, config)),
        );

        // Resolved BEFORE the upload, so a consumer naming a queue the account
        // does not have refuses the deploy while nothing has changed yet.
        const queueConsumers = await this.assembler.queueConsumers(
          config,
          this.provisioner(),
        );

        const migrationTag =
          config.migrations !== undefined
            ? await this.provisioner().getWorkerMigrationTag(worker)
            : undefined;
        const migrations =
          config.migrations !== undefined
            ? this.durableObjectLifecycle.migrations(config, migrationTag)
            : undefined;
        const answer = await this.deployer().deploy({
          scriptName: worker,
          mainModule,
          modules,
          compatibilityDate: config.compatibility_date,
          compatibilityFlags: config.compatibility_flags,
          bindings: this.assembler.bindings(config),
          // ⚠️ Sent in the same upload as the code, which is what removes the
          // window `InfraOrchestrator.up()`'s two-step ordering leaves open.
          // `putScript` turns each entry into a `secret_text` binding beside
          // the resource bindings above.
          secrets: this.secretsFor(ctx, config),
          migrations,
          exports: config.exports,
          observability: config.observability,
          placement: config.placement,
          limits: config.limits,
          crons: config.triggers?.crons ?? [],
          // ⚠️ Without this the deploy ships the script and NOTHING under
          // `public/`, and it does not look like a failure: the asset store
          // misses, the request falls through to the Worker, and `/` still
          // answers 200 because the app renders it server-side. Only the
          // hashed assets 404, so the site is up and unstyled.
          assets: await this.assembler.assets(
            distDir,
            config,
            this.injectedAssets,
          ),
          ...this.assembler.domainsOf(config),
          workersDev: config.workers_dev,
          queueConsumers,
        });
        this.deployedVersionId = answer?.versionId;
        subdomainError = answer?.subdomainError;
      },
    });

    if (ctx.options.domain) {
      return `https://${ctx.options.domain}`;
    }

    return await this.workersDevUrl(
      worker,
      subdomainError,
      run,
      accountSubdomain,
    );
  }

  /**
   * The address a deploy with no custom domain answers on.
   *
   * `environmentOptions.ts` has documented `domain` as "omit to use the adapter's
   * default `*.workers.dev` / preview URL" all along, and nothing implemented
   * the second half: `up` returned `undefined`, so the orchestrator reported
   * `urls: []`, `DeployRegistry.succeeded` stored no url and skipped its own
   * `Deployed to ...` line. A user with no domain got a green deploy, a real
   * Worker, a real database, no link, and nothing saying why.
   *
   * The name needs no work: `NamingService.forContext` already builds
   * `<project>-<env>` and `DeployRunner` passes `${project}-${app}` as the
   * project, so the script is already `acme-api-production`. Only the middle
   * label was missing.
   *
   * ⚠️ **Never written back to `app_instances.url`.** That column is what
   * DERIVES a deploy's domain (`DeployService`), so storing this there would
   * make the next deploy try to attach the workers.dev host as a Custom
   * Domain. The deployment row's own `url` is the right and separate place,
   * and it is what `InfraOrchestrator` fills from this return value.
   *
   * ⚠️ **A step name, not `this.log`.** The deployment log the user reads is
   * fed by the runner's task names (`DeployRunner.runner`), so a fact that has
   * to reach them has to be one. An account with no workers.dev subdomain
   * would otherwise get a successful deploy with no address and no
   * explanation, which is the state this quest was written about.
   */
  protected async workersDevUrl(
    worker: string,
    subdomainError: string | undefined,
    run: RunnerMethod,
    accountSubdomain?: Promise<string | undefined>,
  ): Promise<string | undefined> {
    if (subdomainError) {
      await run({
        name: `No workers.dev address: ${subdomainError}`,
        handler: async () => {},
      });
      return undefined;
    }

    let url: string | undefined;
    await run({
      name: "resolve workers.dev address",
      handler: async () => {
        const subdomain = await (accountSubdomain ??
          this.deployer().getSubdomain());
        if (subdomain) {
          url = `https://${worker}.${subdomain}.workers.dev`;
        }
      },
    });

    if (!url) {
      await run({
        name: "No workers.dev address: this account has no workers.dev subdomain. Register one, or give this app a domain.",
        handler: async () => {},
      });
    }

    return url;
  }

  /**
   * The app's own variables, plus the one the copy's address implies.
   *
   * ⚠️ **Parity with `CloudflareAdapter`, which has derived `PUBLIC_URL` from
   * the configured domain all along.** Without it, absolute links resolve to
   * nothing at runtime - notification emails, OAuth callbacks and the sitemap
   * all read it - so the same app deployed from a laptop and through Lore
   * behaved differently in a way neither side announced.
   *
   * An explicit value always wins. On this path it is a variable the operator
   * set on the copy, and a copy deployed behind a proxy or under a vanity host
   * has to be able to say so.
   *
   * ⚠️ A `PUBLIC_URL` already in the config's `vars` wins too: the CLI writes
   * it there as `plain_text`, and a second binding of the same name as a
   * secret is an upload Cloudflare refuses.
   */
  protected secretsFor(
    ctx: InfraContext<EnvironmentOptions>,
    config: WranglerConfig = {},
  ): Record<string, string> {
    // ⚠️ Never the copy's DATABASE_URL (#Q3509). A Postgres URL there is
    // what selected Hyperdrive: it went to provisioning and migrations, and
    // Cloudflare holds it in the config. The build writes
    // `vars.DATABASE_URL = hyperdrive://HYPERDRIVE`, and Cloudflare refuses
    // a secret beside a var of the same name; the Worker never needs the URL.
    const { DATABASE_URL: _url, ...secrets } = this.appSecrets;
    const domain = ctx.options.domain;
    if (
      !domain ||
      secrets.PUBLIC_URL ||
      config.vars?.PUBLIC_URL !== undefined
    ) {
      return secrets;
    }
    return { ...secrets, PUBLIC_URL: `https://${domain}` };
  }

  /**
   * The assets this deploy ships, supplied by the caller rather than read off
   * a filesystem.
   *
   * ⚠️ **This is how a large site deploys at all.** `DeployRunner` unpacks an
   * artifact into a `MemoryFileSystemProvider`, and the docs site is 49 MB of
   * `dist/public` inside a 128 MB isolate - so it never gets as far as being
   * read. The runner instead walks the archive twice: once to hash, once to
   * feed the upload, and neither pass keeps a file. Set before `up()`, in the
   * same place the credential and the secrets are.
   */
  public useAssets(assets: CloudflareDeployAssets): this {
    this.injectedAssets = assets;
    return this;
  }

  protected injectedAssets?: CloudflareDeployAssets;

  /**
   * ⚠️ Refused rather than implemented. `inspect` and `teardown` answer `plan`,
   * `status` and `down`, which are `alepha infra`'s commands and run on a
   * laptop with the full adapter. A Worker deploy has no surface for them, and
   * a half-answer here would make `plan` report an empty environment as an
   * empty one.
   */
  async inspect(
    _ctx?: InfraContext<EnvironmentOptions>,
    _run?: RunnerMethod,
  ): Promise<InfraState> {
    throw new AlephaError(
      "The worker-side Cloudflare adapter does not inspect. Run `alepha infra status` locally, where the full adapter is.",
    );
  }

  /**
   * Remove what a redeploy can put back, and keep what it cannot.
   *
   * ## ⚠️ The database and the bucket are KEPT, unless the copy is ephemeral
   *
   * A Durable Object namespace is NOT in that list, and the difference is
   * worth stating: `AlephaWebSocketDurableObject` persists nothing - its
   * storage arms one watchdog alarm - so what it holds is live connections,
   * which deleting the Worker drops anyway.
   *
   * Not an omission and not a first cut. Lore drives this with a credential
   * lent to it for deploying, so the line is what the next deploy recreates. A
   * Worker is a build. A KV namespace backs the cache and a queue holds
   * messages in flight - both come back empty, costing a cold cache and
   * whatever had not been consumed.
   *
   * A database and a bucket are what the build was serving. Cloudflare offers
   * no rename and no archive to soften that (`d1.update` takes only
   * `read_replication`, `r2.edit` only a storage class), so "delete it
   * carefully" has no careful version.
   *
   * Keeping them is also what makes this reversible: `ensureD1` and `ensureR2`
   * resolve by NAME, so a copy destroyed and recreated under the same name
   * reattaches its own database with every row still in it.
   *
   * ## The order is the safety property
   *
   * The Worker's queue consumers first: Cloudflare refuses to delete a Worker
   * that still consumes a queue (code 10064), forced or not, and refuses a
   * queue while it is consumed, so with a consumer bound neither ever goes.
   * Every queue it consumes counts, recorded or not (#Q6485): the app may
   * declare consumers of its own. Only this Worker's consumers are removed,
   * never another's, and a queue the record does not name is never deleted.
   *
   * Then the Worker, so nothing is serving against a queue or a cache that is
   * about to go, then the queue, then its dead-letter queue - the queue's
   * consumer is what names it.
   *
   * What does not depend on each other runs together, since a person waits on
   * every call (#Q6496): the queue pair, the cache and the Hyperdrive config,
   * then the bucket and the database. The answer lists them in that fixed
   * order, whichever finished first.
   *
   * ## ⚠️ It takes a RECORD, not a context
   *
   * Every other method here derives names from `ctx.naming`. This one refuses
   * to: a host is LENT, so the account holds resources Lore never created,
   * and what may be deleted is what a deploy wrote down when it made it.
   *
   * ## ⚠️ Every failure is reported, never thrown
   *
   * The caller's job is to strike what went from the record, so a retry
   * resumes instead of restarting. A throw would leave it unable to say what
   * had already gone.
   */
  public async teardownRecorded(
    record: {
      worker?: string;
      d1?: { name: string; id: string };
      hyperdrive?: { name: string; id: string };
      r2?: string;
      kv?: { name: string; id: string };
      queue?: string;
      dlq?: string;
      durableObjects?: boolean;
    },
    options: {
      /**
       * Take the database and the bucket as well.
       *
       * ⚠️ True only for a copy that declared itself EPHEMERAL when it was
       * created, before it held anything. This adapter cannot tell one copy
       * from another and does not try: the claim lives on the instance row,
       * where it was made once and cannot be revised.
       */
      purgeStores?: boolean;
    } = {},
  ): Promise<{
    removed: string[];
    kept: string[];
    failed: Array<{ resource: string; message: string }>;
  }> {
    const api = this.provisioner();
    const removed: string[] = [];
    type Refusal = { resource: string; message: string };
    const failed: Refusal[] = [];

    const attempt = async (
      resource: string,
      act: () => Promise<void>,
    ): Promise<Refusal | string> => {
      try {
        await act();
        return resource;
      } catch (error) {
        return {
          resource,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    };
    const report = (outcomes: Array<Refusal | string>) => {
      for (const outcome of outcomes) {
        if (typeof outcome === "string") {
          removed.push(outcome);
        } else {
          failed.push(outcome);
        }
      }
    };

    // The account's queues, read once for the whole teardown. A refused list
    // is not kept: the next step that needs it asks again.
    let listed: CloudflareQueue[] | undefined;
    const queues = async () => (listed ??= await api.listQueues());

    // Not a resource of the record, so it is never in `removed`. A failure
    // does not stop the rest: the Worker and the queue then stay recorded with
    // Cloudflare's own refusal, and a retry unbinds again. It is reported when
    // the Worker is left standing: once it is gone, so are its consumers. A
    // refused list says nothing of a copy with no queue on record, whose token
    // may lack the Queues permission: the Worker's own refusal is the answer.
    if (record.worker) {
      const worker = record.worker;
      let refusals: string[] = [];
      try {
        refusals = await this.unbindQueueConsumers(api, worker, await queues());
      } catch (error) {
        if (record.queue) {
          refusals = [error instanceof Error ? error.message : String(error)];
        }
      }
      report([await attempt("worker", () => api.deleteWorker(worker))]);
      if (refusals.length > 0 && failed.length > 0) {
        failed.unshift({
          resource: "queue consumer",
          message: refusals.join("; "),
        });
      }
    }
    // ⚠️ The namespace has no delete of its own: the forced script delete
    // above takes it. So it is reported gone whenever the Worker is not left
    // standing, a record whose Worker an earlier run removed included, or the
    // caller could never strike it and a copy holding nothing would read as
    // holding something forever.
    if (
      record.durableObjects &&
      !failed.some((it) => it.resource === "worker")
    ) {
      removed.push("durableObjects");
    }

    const { queue, dlq, kv, hyperdrive, r2, d1 } = record;

    const deleteQueues = async () => {
      const outcomes: Array<Refusal | string> = [];
      if (queue) {
        outcomes.push(
          await attempt("queue", async () =>
            api.deleteQueue(queue, await queues()),
          ),
        );
      }
      if (dlq) {
        outcomes.push(
          await attempt("dlq", async () =>
            api.deleteQueue(dlq, await queues()),
          ),
        );
      }
      return outcomes;
    };
    report(
      (
        await Promise.all([
          deleteQueues(),
          kv ? attempt("kv", () => api.deleteKV(kv.id)) : [],
          // The config only, recreated by the next deploy: the Postgres
          // database behind it is the operator's, outside this account, and
          // never touched.
          hyperdrive
            ? attempt("hyperdrive", () => api.deleteHyperdrive(hyperdrive.id))
            : [],
        ])
      ).flat(),
    );

    // ⚠️ LAST, and only for an ephemeral copy. Everything above is recreated by
    // the next deploy; these two are not, so they are attempted only once the
    // cheap things have already gone.
    if (options.purgeStores) {
      report(
        (
          await Promise.all([
            r2 ? attempt("r2", () => api.deleteR2(r2)) : [],
            d1 ? attempt("d1", () => api.deleteD1(d1.id)) : [],
          ])
        ).flat(),
      );
      return { removed, kept: [], failed };
    }

    // Named so the caller can say the data is still there, rather than leaving
    // an operator to assume it either way.
    const kept = [
      record.d1 ? `d1:${record.d1.name}` : undefined,
      record.r2 ? `r2:${record.r2}` : undefined,
    ].filter((it): it is string => !!it);

    return { removed, kept, failed };
  }

  /**
   * Remove `worker`'s consumer from every queue of the account that has one,
   * and no other Worker's. The queues themselves are left alone.
   *
   * Every queue is attempted, so one refusal does not leave the others bound:
   * the refusals are answered, one message per queue. Throws only when the
   * queues cannot be listed.
   *
   * @param queues the account's queues, for a caller that already read them.
   */
  protected async unbindQueueConsumers(
    api: CloudflareProvisionClient,
    worker: string,
    queues?: CloudflareQueue[],
  ): Promise<string[]> {
    const refusals: string[] = [];
    for (const queue of queues ?? (await api.listQueues())) {
      try {
        await api.deleteQueueConsumer(queue.queue_id, worker, queue);
      } catch (error) {
        refusals.push(
          `${queue.queue_name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return refusals;
  }

  /**
   * ⚠️ The ADAPTER interface's teardown, which this deliberately does not
   * implement. It derives every name from the context, and on a lent host
   * that is the delete this class exists to refuse - see
   * {@link teardownRecorded}, which takes what a deploy wrote down instead.
   */
  async teardown(
    _ctx?: InfraContext<EnvironmentOptions>,
    _run?: RunnerMethod,
  ): Promise<void> {
    throw new AlephaError(
      "The worker-side Cloudflare adapter tears down only what a deploy recorded, through `teardownRecorded`. `alepha infra down` is the one that derives names, and it runs locally against your own account.",
    );
  }
}
