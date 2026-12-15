import { $inject, Alepha, AlephaError } from "alepha";
import { BuildCloudflareTask } from "alepha/cli";
import { AssetWalker, BuildManifestReader } from "alepha/cli";
import type { RunnerMethod } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import {
  type EnvironmentOptions,
  environmentOptionsSchema,
} from "../schemas/environmentOptions.ts";
import {
  type CloudflareAssetEntry,
  CloudflareAssetManifest,
} from "../services/CloudflareAssetManifest.ts";
import {
  type CloudflareDeployAssets,
  CloudflareDeployClient,
  type CloudflareDeployPlan,
  type CloudflareQueueConsumerSettings,
} from "../services/CloudflareDeployClient.ts";
import { CloudflareProvisionClient } from "../services/CloudflareProvisionClient.ts";
import {
  type D1MigrationTransport,
  D1MigrationsService,
} from "../services/D1MigrationsService.ts";
import {
  DurableObjectLifecycle,
  type DurableObjectLifecycleConfig,
} from "../services/DurableObjectLifecycle.ts";
import { PostgresMigrationsService } from "../services/PostgresMigrationsService.ts";
import { PostgresUrlReader } from "../services/PostgresUrlReader.ts";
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

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly buildTask = $inject(BuildCloudflareTask);
  protected readonly durableObjectLifecycle = $inject(DurableObjectLifecycle);
  protected readonly migrations = $inject(D1MigrationsService);
  protected readonly postgresMigrations = $inject(PostgresMigrationsService);
  protected readonly assetManifest = $inject(CloudflareAssetManifest);
  protected readonly walker = $inject(AssetWalker);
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
   * The instance's Postgres `DATABASE_URL`, when its secrets carry one
   * (`postgres:` or `postgresql:`): the database is then Postgres through
   * Hyperdrive instead of D1. Undefined otherwise.
   */
  protected async postgresUrl(): Promise<string | undefined> {
    const url = this.appSecrets.DATABASE_URL;
    if (!url) {
      return undefined;
    }
    const { DatabaseUrlParser } = await import("alepha/orm");
    return new DatabaseUrlParser().isPostgres(url) ? url : undefined;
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
      ? await this.postgresUrl()
      : undefined;
    if (ctx.resources.hasDatabase) {
      await this.assertDialectKept(ctx, postgres ? "postgres" : "sqlite");
    }
    if (postgres) {
      await this.assertPostgresMigrations(ctx);
      // A Postgres instance (#Q3510): a Hyperdrive config instead of a D1
      // database, PATCHed with the instance's URL on every deploy (a rotated
      // password cannot be detected) and caching off. Only the config this
      // copy recorded is ever taken over: the credential is lent, and the
      // account may hold a stranger's config of the same name.
      const name = ctx.naming.hyperdrive();
      tasks.push({
        name: `provision hyperdrive (${name})`,
        handler: async () => {
          const config = await api.ensureHyperdrive(name, postgres, {
            knownId:
              this.knownResources.hyperdrive?.name === name
                ? this.knownResources.hyperdrive.id
                : undefined,
            adoptByName: false,
          });
          // What `BuildCloudflareTask.enhanceHyperdrive` binds; it writes
          // `DATABASE_URL=hyperdrive://HYPERDRIVE` itself. The instance's
          // URL never reaches the Worker: Cloudflare holds it.
          this.provisioned.HYPERDRIVE_ID = config.id;
          if (this.appSecrets.POSTGRES_SCHEMA) {
            this.provisioned.POSTGRES_SCHEMA = this.appSecrets.POSTGRES_SCHEMA;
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
          const dlq = `${name}-dlq`;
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
    const postgres = await this.postgresUrl();
    if (postgres) {
      // A Postgres instance (#Q3508): the artifact's migrations/postgres/,
      // read from the deploy's own filesystem and applied over a direct
      // connection. The URL is the instance's secret and is never logged.
      const target = new PostgresUrlReader().read(postgres).hostname;
      await run({
        name: `migrate postgres (${target})`,
        handler: async () => {
          this.migrationsApplied = await this.postgresMigrations.apply({
            url: postgres,
            schema: this.appSecrets.POSTGRES_SCHEMA,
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
      d1Import: (databaseId, sql) => api.d1Import(databaseId, sql),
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
    this.refuseUnsupported(config);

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
        const modules = await this.modules(distDir, config);
        // The fallback is the workerd slice's entry wrapper. In practice
        // `config.main` is always set (to `./main.cloudflare.js`), but a
        // default naming a file no build produces would be a trap: the
        // failure below is about a main_module nobody uploaded.
        const mainModule = this.moduleName(config.main ?? "index.workerd.js");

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
        modules.push(...(await this.sourceMaps(distDir, modules, config)));

        // Resolved BEFORE the upload, so a consumer naming a queue the account
        // does not have refuses the deploy while nothing has changed yet.
        const queueConsumers = await this.queueConsumers(config);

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
          bindings: this.bindings(config),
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
          assets: await this.assets(distDir, config),
          ...this.domainsOf(config),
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
   * The name a module is uploaded under, from a path a config wrote relative.
   *
   * ⚠️ A generated `wrangler.jsonc` writes `main: "./main.cloudflare.js"`,
   * and {@link modules} names every part from a directory listing, so the
   * parts carry no `./`. The two spellings have to be reconciled somewhere,
   * and it is here rather than in the build, because the upload set is what
   * defines the namespace the entry has to live in.
   */
  protected moduleName(path: string): string {
    return path.replace(/^\.?\//, "");
  }

  /**
   * `dist/public`, as the manifest a deploy is negotiated with plus a reader.
   *
   * ⚠️ **`undefined` here is a site that serves nothing but SSR.** The client
   * runs its whole asset pipeline behind `plan.assets ? …`, so an adapter that
   * does not answer this silently opts out of it, and the deploy still reports
   * success. That is what shipped until 2026-09-08.
   *
   * ## ⚠️ The manifest is built one file at a time
   *
   * {@link CloudflareAssetManifest.build} takes every file's bytes at once,
   * which is the convenient call and the wrong one here: this runs inside
   * Lore's 128 MB Worker, and holding the whole tree a second time is the
   * memory the batching in `CloudflareDeployClient` exists to avoid. Hashing
   * per entry and reading again through {@link CloudflareDeployAssets.read}
   * costs a second read of the files Cloudflare actually asks for, which is
   * usually none of them.
   *
   * ## ⚠️ `directory` and `binding` do not go to the API
   *
   * They are how wrangler finds the files on a disk Cloudflare never sees.
   * What must reach it is behaviour - `not_found_handling` and
   * `run_worker_first` - because those decide whether a miss is a real 404 or
   * the app's NotFound component served under a 200, which crawlers index.
   */
  protected async assets(
    distDir: string,
    config: WranglerConfig,
  ): Promise<CloudflareDeployAssets | undefined> {
    if (!config.assets) {
      return undefined;
    }
    // ⚠️ When the runner has them, they never touched a filesystem: it walks
    // the archive instead, because materialising a 49 MB asset tree inside a
    // 128 MB isolate is what killed the docs site. See {@link useAssets}.
    //
    // ⚠️ The runner's own `config` carries the `_headers` / `_redirects` texts
    // it caught on its first pass, so it is MERGED into the wrangler config
    // here and never replaced by it: spreading the injected assets and then
    // setting `config` is the line that silently dropped them.
    if (this.injectedAssets) {
      return {
        ...this.injectedAssets,
        config: this.assetConfig(config, this.injectedAssets.config),
      };
    }
    const root = this.fs.join(distDir, "public");
    if (!(await this.fs.exists(root))) {
      return undefined;
    }

    const manifest: Record<string, CloudflareAssetEntry> = {};
    const paths = new Map<string, string>();
    const texts: Record<string, string> = {};
    // ⚠️ Through the shared walker, with pack's excludes (#Q3378): a walk of
    // its own uploaded `*.map` and `.DS_Store`, which a Lore deploy of the same
    // build never sees because the archive left them out.
    for (const entry of await this.walker.walk(root)) {
      const path = this.fs.join(root, entry);
      const bytes = new Uint8Array(await this.fs.readFile(path));
      const key = this.assetManifest.key(entry);
      // ⚠️ Configuration, not a page: its text goes in the asset config and
      // the file itself is never uploaded. See `isConfigFile`.
      if (this.assetManifest.isConfigFile(key)) {
        const field = this.assetManifest.configField(key);
        if (field) {
          texts[field] = new TextDecoder().decode(bytes);
        }
        continue;
      }
      manifest[key] = {
        hash: await this.assetManifest.hash(bytes, entry),
        size: bytes.length,
      };
      paths.set(key, path);
    }

    // An `assets` block over an empty directory would open an upload session
    // for nothing, which Cloudflare answers by asking for nothing - harmless,
    // and still a request per deploy that says something untrue.
    if (paths.size === 0) {
      return undefined;
    }

    return {
      manifest,
      read: async (key) => {
        const path = paths.get(key);
        if (!path) {
          throw new AlephaError(
            `Cloudflare asked for the asset \`${key}\`, which is not one this deploy sent. Refusing to guess which file it meant.`,
          );
        }
        return new Uint8Array(await this.fs.readFile(path));
      },
      ...(this.assetConfig(config, texts)
        ? { config: this.assetConfig(config, texts) }
        : undefined),
    };
  }

  /**
   * The asset behaviour that travels to the API, and nothing wrangler-local.
   *
   * `directory` and `binding` say how wrangler finds the files on a disk
   * Cloudflare never sees. `not_found_handling` and `run_worker_first` decide
   * whether a miss is a real 404 or the app's NotFound component under a 200,
   * which crawlers index, so those have to arrive.
   *
   * `files` is the text of `dist/public/_headers` and `_redirects`, keyed by
   * the field the API reads them under, which is how wrangler sends them:
   * raw, for Cloudflare to parse server-side. It is merged in, never
   * substituted, since a site has both a `not_found_handling` and a
   * `_headers`.
   */
  protected assetConfig(
    config: WranglerConfig,
    files: Record<string, unknown> = {},
  ): Record<string, unknown> | undefined {
    const assetConfig: Record<string, unknown> = { ...config.assets, ...files };
    delete assetConfig.directory;
    delete assetConfig.binding;
    return Object.keys(assetConfig).length > 0 ? assetConfig : undefined;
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
   * Whether this entry is the Worker's own entry point.
   */
  protected isMainModule(entry: string, config: WranglerConfig): boolean {
    return this.moduleName(config.main ?? "index.workerd.js") === entry;
  }

  /**
   * The `rules` globs the build wrote, or the legacy behaviour when it wrote
   * none.
   *
   * An artifact from a build that predates scoped rules carries no `rules` at
   * all. Uploading everything is what that build meant, and it was correct for
   * a single-slice artifact, so an absent list is answered with `undefined`
   * rather than an empty one that would upload nothing.
   */
  protected moduleGlobs(config: WranglerConfig): string[] | undefined {
    const globs = config.rules?.flatMap((rule) => rule.globs ?? []);
    return globs?.length ? globs : undefined;
  }

  /**
   * Whether one entry path is covered by the config's module globs.
   *
   * Only the two shapes `BuildCloudflareTask` emits are understood: an exact
   * file name, and `<dir>/*.js`. A glob it cannot read is treated as a miss
   * rather than a match, so an unreadable rule under-uploads and fails loudly
   * at validation instead of quietly shipping a slice it was meant to exclude.
   */
  protected matchesModuleGlobs(
    entry: string,
    globs: string[] | undefined,
  ): boolean {
    if (!globs) {
      return true;
    }
    return globs.some((glob) => {
      if (!glob.includes("*")) {
        return entry === glob;
      }
      const parts = glob.split("*");
      if (parts.length !== 2) {
        return false;
      }
      const [prefix, suffix] = parts;
      return (
        entry.startsWith(prefix) &&
        entry.endsWith(suffix) &&
        // A `*` names files in ONE directory, never a subtree.
        !entry.slice(prefix.length).includes("/")
      );
    });
  }

  /**
   * The module set, from the config's own `rules` globs.
   *
   * ⚠️ No import-graph walk. With `no_bundle` wrangler globs files under the
   * module root against `rules` and excludes the entry, and the generated
   * config sets
   * `rules: [{ type: "ESModule", globs: ["index.workerd.js", "server/workerd/*.js"] }]`,
   * so the upload set is a directory listing.
   *
   * ⚠️ Scoped to the workerd slice, which is why the slices are namespaced. A
   * `--runtime node,workerd` build leaves both in one `dist/`, and a glob one
   * level wider uploads every Node chunk with them.
   */
  protected async modules(
    distDir: string,
    config: WranglerConfig,
  ): Promise<Array<{ name: string; bytes: Uint8Array; type?: string }>> {
    const modules: Array<{ name: string; bytes: Uint8Array; type?: string }> =
      [];
    const entries = await this.fs.ls(distDir, { recursive: true });
    const globs = this.moduleGlobs(config);
    for (const entry of entries) {
      if (!entry.endsWith(".js") && !entry.endsWith(".mjs")) continue;
      // `public/` is served as assets, not uploaded as modules.
      if (entry.startsWith("public/")) continue;
      /*
        ⚠️ **Scoped to the slice the config names**, not "every .js under the
        root". A `--runtime node,workerd` artifact carries `server/node/` and
        `index.node.js` beside the workerd ones, and this walk would upload all
        of them: a Worker twice the size it needs, or a Node chunk importing a
        node builtin and a deploy refused at validation.

        `BuildCloudflareTask` already writes globs naming the workerd slice; on
        the CLI path wrangler applies them itself. Here nothing does, so this
        is where the same rule has to be enforced, or the two deploy paths
        disagree about what an artifact contains.
      */
      // ⚠️ The entry module is always uploaded, whatever the globs say.
      // wrangler EXCLUDES `main` from `rules` by design  -  it is the main
      // module, not a matched one  -  so a glob set that happens not to cover it
      // is correct config and would still make the upload reject itself with
      // "the entry must be one of the modules".
      if (
        !this.isMainModule(entry, config) &&
        !this.matchesModuleGlobs(entry, globs)
      ) {
        continue;
      }
      modules.push({
        name: entry,
        bytes: new Uint8Array(await this.fs.readFile(`${distDir}/${entry}`)),
      });
    }
    if (modules.length === 0) {
      throw new AlephaError(
        `No modules to upload under ${distDir}. The artifact carries no built server.`,
      );
    }
    return modules;
  }

  /**
   * Cloudflare's caps on one source map: 15 MiB gzipped, 60 MiB as sent.
   */
  protected static readonly SOURCE_MAP_MAX_GZIPPED_BYTES = 15 * 1024 * 1024;
  protected static readonly SOURCE_MAP_MAX_BYTES = 60 * 1024 * 1024;

  /**
   * The source map of each uploaded module, as wrangler (4.150+) uploads them
   * by default: a part named `<module>.map`, typed `application/source-map`,
   * its `file` set to the module and its `sources` stripped of leading `./`
   * and `../`. Cloudflare applies them after the Worker runs, so they cost no
   * CPU, bundle size or cold start.
   *
   * `upload_source_maps: false` opts out. Absent, a module whose
   * `sourceMappingURL` points at a file that is not there (a Lore artifact
   * ships none), whose map does not parse,
   * or whose map is over Cloudflare's caps is uploaded without its map, named
   * in one log line: never a failed deploy, as wrangler's default is not.
   * `true` is wrangler's strict mode: the same cases refuse the deploy.
   */
  protected async sourceMaps(
    distDir: string,
    modules: Array<{ name: string; bytes: Uint8Array }>,
    config: WranglerConfig,
  ): Promise<Array<{ name: string; bytes: Uint8Array; type: string }>> {
    if (config.upload_source_maps === false) {
      return [];
    }
    const maps: Array<{ name: string; bytes: Uint8Array; type: string }> = [];
    const skipped: string[] = [];
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    for (const module of modules) {
      const url = this.sourceMappingUrl(decoder.decode(module.bytes));
      if (!url || url.startsWith("data:")) {
        continue;
      }
      const dir = module.name.includes("/")
        ? module.name.slice(0, module.name.lastIndexOf("/") + 1)
        : "";
      const path = this.joinRelative(`${dir}${url}`);
      if (!path || !(await this.fs.exists(`${distDir}/${path}`))) {
        skipped.push(`${module.name} (no ${url})`);
        continue;
      }
      let map: { file?: string; sourceRoot?: string; sources?: string[] };
      try {
        map = JSON.parse(
          decoder.decode(await this.fs.readFile(`${distDir}/${path}`)),
        );
      } catch {
        skipped.push(`${module.name} (unreadable map)`);
        continue;
      }
      map.file = module.name;
      if (map.sourceRoot) {
        map.sourceRoot = this.stripRelativePrefix(map.sourceRoot);
      }
      map.sources = (map.sources ?? []).map((source) =>
        this.stripRelativePrefix(source),
      );
      const bytes = encoder.encode(JSON.stringify(map));
      if (
        bytes.byteLength > WorkerCloudflareAdapter.SOURCE_MAP_MAX_BYTES ||
        (await this.gzippedSize(bytes)) >
          WorkerCloudflareAdapter.SOURCE_MAP_MAX_GZIPPED_BYTES
      ) {
        skipped.push(`${module.name} (map over Cloudflare's size cap)`);
        continue;
      }
      maps.push({
        name: `${module.name}.map`,
        bytes,
        type: "application/source-map",
      });
    }
    if (skipped.length > 0) {
      if (config.upload_source_maps === true) {
        throw new AlephaError(
          `upload_source_maps is true, and ${skipped.length} module(s) have no usable source map: ${skipped.join(", ")}. Remove the key to upload without them.`,
        );
      }
      // A Lore artifact carries no maps at all, so this can be every module:
      // a count and the first few, not hundreds of names.
      const shown = skipped.slice(0, 5).join(", ");
      const more = skipped.length > 5 ? ` and ${skipped.length - 5} more` : "";
      this.log.info(
        `Uploading ${skipped.length} module(s) without a source map: ${shown}${more}`,
      );
    }
    return maps;
  }

  /**
   * The last `sourceMappingURL` comment of a module, as a bundler writes it.
   */
  protected sourceMappingUrl(code: string): string | undefined {
    const matches = [
      ...code.matchAll(/\/\/[#@] sourceMappingURL=([^\s'"]+)\s*$/gm),
    ];
    return matches.at(-1)?.[1];
  }

  /**
   * `a/b/../c.map` as `a/c.map`; `undefined` for a path leaving the root.
   */
  protected joinRelative(path: string): string | undefined {
    const parts: string[] = [];
    for (const part of path.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (parts.length === 0) return undefined;
        parts.pop();
        continue;
      }
      parts.push(part);
    }
    return parts.join("/");
  }

  /**
   * wrangler's `cleanPathPrefix`: leading `./`, `../` (and their Windows
   * spellings) removed, so a source reads as a project path.
   */
  protected stripRelativePrefix(path: string): string {
    let out = path;
    for (;;) {
      const next = out.replace(/^(\.\.?[\\/])+/, "");
      if (next === out) return out;
      out = next;
    }
  }

  /**
   * Gzipped byte length, through the web `CompressionStream` both Node and
   * workerd have, since this adapter runs in Lore's deploy Worker too.
   */
  protected async gzippedSize(bytes: Uint8Array): Promise<number> {
    const stream = new Blob([bytes as never])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    return (await new Response(stream).arrayBuffer()).byteLength;
  }

  /**
   * The generated config's bindings, as the API's own binding objects.
   */
  protected bindings(config: WranglerConfig): Array<Record<string, unknown>> {
    const bindings = this.durableObjectLifecycle.bindings(config);
    for (const database of config.d1_databases ?? []) {
      bindings.push({
        type: "d1",
        name: database.binding,
        id: database.database_id,
      });
    }
    for (const bucket of config.r2_buckets ?? []) {
      bindings.push({
        type: "r2_bucket",
        name: bucket.binding,
        bucket_name: bucket.bucket_name,
      });
    }
    for (const namespace of config.kv_namespaces ?? []) {
      bindings.push({
        type: "kv_namespace",
        name: namespace.binding,
        namespace_id: namespace.id,
      });
    }
    for (const queue of config.queues?.producers ?? []) {
      bindings.push({
        type: "queue",
        name: queue.binding,
        queue_name: queue.queue,
      });
    }
    for (const dataset of config.analytics_engine_datasets ?? []) {
      bindings.push({
        type: "analytics_engine",
        name: dataset.binding,
        dataset: dataset.dataset,
      });
    }
    // Worker-to-worker bindings, from `cloudflare({ services })`. Until #Q2615
    // they reached Cloudflare only through `wrangler deploy`, so a Lore deploy
    // of an app with one shipped a Worker whose `env.<BINDING>` was absent.
    for (const service of config.services ?? []) {
      bindings.push({
        type: "service",
        name: service.binding,
        service: service.service,
        ...(service.environment ? { environment: service.environment } : {}),
        ...(service.entrypoint ? { entrypoint: service.entrypoint } : {}),
      });
    }
    // The Postgres path: `DATABASE_URL=hyperdrive://<binding>` names this.
    for (const entry of config.hyperdrive ?? []) {
      bindings.push({
        type: "hyperdrive",
        name: entry.binding,
        id: entry.id,
      });
    }
    // Cloudflare Artifacts, git repositories as a binding (Lore's Build
    // pillar). wrangler names the key `binding`; the API names it `name`. The
    // namespace needs no provisioning: binding one is enough for it to exist.
    for (const entry of config.artifacts ?? []) {
      bindings.push({
        type: "artifacts",
        name: entry.binding,
        namespace: entry.namespace,
      });
    }
    // ⚠️ wrangler carries `send_email` on its own, and this upload does not:
    // an app with `AlephaEmailCloudflare` deployed through Lore would lose
    // `env.SEND_EMAIL` and fail every send behind a green deploy. The address
    // keys are the API's own names, so they travel as they are.
    for (const email of config.send_email ?? []) {
      bindings.push({ type: "send_email", ...email });
    }
    // The same for Workers AI: without it `env.AI` is undefined on a Lore
    // deploy and `WorkersAiProvider` fails at start.
    if (config.ai?.binding) {
      bindings.push({ type: "ai", name: config.ai.binding });
    }
    for (const [name, text] of Object.entries(config.vars ?? {})) {
      bindings.push({ type: "plain_text", name, text: String(text) });
    }
    // ⚠️ A separate fact from uploading the files. `not_found_handling`
    // governs `env.ASSETS.fetch()` from inside the Worker, so an app that
    // calls it against a missing binding fails at runtime rather than here.
    if (config.assets?.binding) {
      bindings.push({ type: "assets", name: config.assets.binding });
    }
    return bindings;
  }

  /**
   * Every top-level key of a generated `wrangler.jsonc` this upload knows
   * what to do with.
   *
   * ⚠️ **The contract with `build.cloudflare.config`.** That object is spread
   * into the config wholesale, and `wrangler deploy` honoured any key in it.
   * The API upload maps a fixed list, so a key outside it (`vectorize`,
   * `browser`, `tail_consumers`, ...) would ship a Worker without it behind a
   * green deploy. Refused by name instead, by {@link refuseUnsupported}.
   *
   * The first five are wrangler's own and need no API counterpart: `name` is
   * the script name the deploy already passes, the module rules are applied by
   * {@link modules}.
   */
  public static readonly SUPPORTED_CONFIG_KEYS: ReadonlySet<string> = new Set([
    "$schema",
    "name",
    "main",
    "rules",
    "no_bundle",
    "compatibility_date",
    "compatibility_flags",
    "workers_dev",
    "vars",
    "triggers",
    "routes",
    "assets",
    "observability",
    "placement",
    "limits",
    "d1_databases",
    "r2_buckets",
    "kv_namespaces",
    "queues",
    "analytics_engine_datasets",
    "send_email",
    "ai",
    "services",
    "hyperdrive",
    "artifacts",
    "durable_objects",
    "migrations",
    "exports",
    // Read by `sourceMaps`: absent or `true` uploads them, `false` opts out.
    "upload_source_maps",
    // Only `false`, which is what every deploy sets already: see
    // `refuseUnsupported` (#Q4338).
    "preview_urls",
  ]);

  /**
   * Refuse a config this upload would silently deploy less of.
   *
   * Two shapes: a top-level key outside {@link SUPPORTED_CONFIG_KEYS}, and a
   * route the API path cannot attach. Only custom domains are attached, and
   * only one (`workers.domains.update`, account-level); a zone route pattern
   * needs `workers.routes`, which is zone-scoped and is not this deploy's to
   * make.
   */
  protected refuseUnsupported(config: WranglerConfig): void {
    const unknown = Object.keys(config).filter(
      (key) => !WorkerCloudflareAdapter.SUPPORTED_CONFIG_KEYS.has(key),
    );
    if (unknown.length > 0) {
      throw new AlephaError(
        `The deploy config carries ${unknown.map((key) => `\`${key}\``).join(", ")}, which the Cloudflare API upload does not send. Remove ${unknown.length === 1 ? "it" : "them"} from \`build.cloudflare.config\` rather than deploy a Worker without ${unknown.length === 1 ? "it" : "them"}.`,
      );
    }
    // ⚠️ `CloudflareDeployClient.putSubdomain` turns preview URLs off on every
    // deploy (`previews_enabled: false`), so `false` asks for what happens
    // anyway and `true` for what this upload never does.
    if (config.preview_urls !== undefined && config.preview_urls !== false) {
      throw new AlephaError(
        "The deploy config sets `preview_urls`, but the Cloudflare API upload turns preview URLs off on every deploy. Remove the key from `build.cloudflare.config`, or set it to `false`, which is what the deploy does already.",
      );
    }
    const routes = config.routes ?? [];
    const zoneRoutes = routes.filter((route) => !route.custom_domain);
    if (zoneRoutes.length > 0) {
      throw new AlephaError(
        `The deploy config routes ${zoneRoutes.map((route) => `\`${route.pattern}\``).join(", ")} without \`custom_domain\`. The API upload attaches custom domains only; use the environment's \`domain\` option instead.`,
      );
    }
  }

  /**
   * The deploy config's Custom Domains as the plan's: the first is the app's
   * `domain`, any after it an alias attached beside it (#Q3755).
   */
  protected domainsOf(
    config: WranglerConfig,
  ): Pick<CloudflareDeployPlan, "domain" | "aliases"> {
    const [first, ...rest] = (config.routes ?? [])
      .filter((it) => it.custom_domain && it.pattern)
      .map((it) => ({ hostname: it.pattern as string }));
    if (!first) {
      return {};
    }
    return rest.length > 0
      ? { domain: first, aliases: rest }
      : { domain: first };
  }

  /**
   * The generated config's queue consumers, by queue id and in the API's
   * vocabulary.
   *
   * ⚠️ **Without this, nothing consumes the job queue.** `provision` creates
   * it, `bindings()` gives the Worker a producer, and the consumer
   * `BuildCloudflareTask.enhanceQueue` writes stayed in the file: an app with
   * `AlephaApiJobsQueue` would push every `$job` into a queue no Worker reads,
   * behind a green deploy.
   *
   * ⚠️ **Resolved, never created.** A consumer the account has no queue for is
   * refused by name rather than provisioned here: `provision` makes the queues
   * Lore records for teardown, and a queue made at deploy time is one no
   * teardown knows about, on a host that was only lent. This is also
   * wrangler's rule, which refuses a consumer of a queue that does not exist.
   *
   * ⚠️ **wrangler's units are not the API's.** `max_batch_timeout` is seconds
   * and `max_wait_time_ms` is milliseconds, the same conversion wrangler makes
   * on its own way to this endpoint.
   *
   * `undefined` for an app that consumes nothing, and then Cloudflare is not
   * asked about queues at all.
   */
  protected async queueConsumers(
    config: WranglerConfig,
  ): Promise<CloudflareDeployPlan["queueConsumers"]> {
    const consumers = config.queues?.consumers ?? [];
    if (consumers.length === 0) {
      return undefined;
    }

    const queues = await this.provisioner().listQueues();
    return consumers.map((consumer) => {
      const queue = queues.find((it) => it.queue_name === consumer.queue);
      if (!queue) {
        throw new AlephaError(
          `The deploy config consumes the queue \`${consumer.queue}\`, which this account does not have. Provisioning creates the job queue an app with AlephaApiJobsQueue produces to; any other queue a consumer names has to exist before the deploy.`,
        );
      }
      const settings: CloudflareQueueConsumerSettings = {
        batch_size: consumer.max_batch_size,
        max_retries: consumer.max_retries,
        max_wait_time_ms:
          consumer.max_batch_timeout === undefined
            ? undefined
            : consumer.max_batch_timeout * 1000,
        max_concurrency: consumer.max_concurrency,
        retry_delay: consumer.retry_delay,
      };
      return {
        queueId: queue.queue_id,
        deadLetterQueue: consumer.dead_letter_queue,
        // Absent keys rather than `undefined` ones, so the body the API gets
        // states only what the config declared.
        settings: Object.fromEntries(
          Object.entries(settings).filter(([, value]) => value !== undefined),
        ),
      };
    });
  }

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
   * Worker first, so nothing is serving against a queue or a cache that is
   * about to go, then the queue, then its dead-letter queue - the queue's
   * consumer is what names it - then the namespace.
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
    const failed: Array<{ resource: string; message: string }> = [];

    const attempt = async (resource: string, act: () => Promise<void>) => {
      try {
        await act();
        removed.push(resource);
      } catch (error) {
        failed.push({
          resource,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    };

    if (record.worker) {
      await attempt("worker", () => api.deleteWorker(record.worker as string));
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
    if (record.queue) {
      await attempt("queue", () => api.deleteQueue(record.queue as string));
    }
    if (record.dlq) {
      await attempt("dlq", () => api.deleteQueue(record.dlq as string));
    }
    if (record.kv) {
      await attempt("kv", () => api.deleteKV(record.kv!.id));
    }
    // The config only, recreated by the next deploy: the Postgres database
    // behind it is the operator's, outside this account, and never touched.
    if (record.hyperdrive) {
      await attempt("hyperdrive", () =>
        api.deleteHyperdrive(record.hyperdrive!.id),
      );
    }

    // ⚠️ LAST, and only for an ephemeral copy. Everything above is recreated by
    // the next deploy; these two are not, so they are attempted only once the
    // cheap things have already gone.
    if (options.purgeStores) {
      if (record.r2) {
        await attempt("r2", () => api.deleteR2(record.r2 as string));
      }
      if (record.d1) {
        await attempt("d1", () => api.deleteD1(record.d1!.id));
      }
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

/**
 * The slice of a generated `wrangler.jsonc` a deploy reads back.
 *
 * Loosely typed on purpose: the file is written by `BuildCloudflareTask`, which
 * owns its shape, and pinning a second definition here is how the two come to
 * disagree about a field one of them emits.
 */
interface WranglerConfig extends DurableObjectLifecycleConfig {
  main?: string;
  /**
   * Module rules, as `BuildCloudflareTask` writes them.
   *
   * ⚠️ Under `no_bundle` these globs ARE the upload set, scoped to the workerd
   * slice. {@link WorkerCloudflareAdapter.modules} applies them by hand,
   * because on this path nothing else does: the CLI hands the directory to
   * wrangler, while here the modules are read and posted directly.
   */
  rules?: Array<{ type?: string; globs?: string[] }>;
  /**
   * wrangler's key: `false` keeps the modules' source maps out of the upload.
   */
  upload_source_maps?: boolean;
  compatibility_date?: string;
  compatibility_flags?: string[];
  workers_dev?: boolean;
  /**
   * Accepted as `false` only: the deploy turns preview URLs off itself.
   */
  preview_urls?: boolean;
  vars?: Record<string, unknown>;
  triggers?: { crons?: string[] };
  routes?: Array<{ pattern?: string; custom_domain?: boolean }>;
  /**
   * `directory` and `binding` are wrangler's own; every other key is asset
   * behaviour and travels to the API. See {@link WorkerCloudflareAdapter.assets}.
   */
  assets?: { directory?: string; binding?: string } & Record<string, unknown>;
  d1_databases?: Array<{ binding: string; database_id: string }>;
  r2_buckets?: Array<{ binding: string; bucket_name: string }>;
  kv_namespaces?: Array<{ binding: string; id: string }>;
  ai?: { binding: string };
  send_email?: Array<{
    name: string;
    destination_address?: string;
    allowed_destination_addresses?: string[];
    allowed_sender_addresses?: string[];
  }>;
  queues?: {
    producers?: Array<{ binding: string; queue: string }>;
    /**
     * wrangler's consumer keys, which are not the API's. See
     * {@link WorkerCloudflareAdapter.queueConsumers}.
     */
    consumers?: Array<{
      queue: string;
      dead_letter_queue?: string;
      max_retries?: number;
      max_batch_size?: number;
      /**
       * Seconds.
       */
      max_batch_timeout?: number;
      max_concurrency?: number;
      retry_delay?: number;
    }>;
  };
  analytics_engine_datasets?: Array<{ binding: string; dataset: string }>;
  /**
   * Worker-to-worker bindings, as `BuildCloudflareTask.enhanceServices` writes
   * them from `cloudflare({ services })`.
   */
  services?: Array<{
    binding: string;
    service: string;
    environment?: string;
    entrypoint?: string;
  }>;
  /**
   * The Postgres path's binding, as `BuildCloudflareTask.enhanceHyperdrive`
   * writes it.
   */
  hyperdrive?: Array<{ binding: string; id: string }>;
  /**
   * Cloudflare Artifacts namespaces, in wrangler's shape.
   */
  artifacts?: Array<{ binding: string; namespace: string }>;
  migrations?: Array<Record<string, unknown>>;
  observability?: Record<string, unknown>;
  placement?: Record<string, unknown>;
  limits?: Record<string, unknown>;
}
