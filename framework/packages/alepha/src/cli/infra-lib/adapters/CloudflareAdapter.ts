import {
  $inject,
  $store,
  AlephaError,
  type Alepha as AlephaInstance,
} from "alepha";
import {
  type BuildTaskContext,
  configuredDialects,
  dbOptions,
} from "alepha/cli";
import { EnvUtils, Runner, type RunnerMethod } from "alepha/command";
import { ShellProvider } from "alepha/system";

import { infraOptions } from "../atoms/infraOptions.ts";
import {
  type CloudflareEnvironmentOptions,
  cloudflareEnvironmentOptionsSchema,
} from "../schemas/cloudflareEnvironmentOptions.ts";
import {
  readManifestVariables,
  EXCLUDED_SECRET_KEYS as SHARED_EXCLUDED_SECRET_KEYS,
  resolveSecretKeySet,
  selectSecrets,
  undeclaredSecretsWarning,
} from "../secretKeys.ts";
import { CloudflareCredentialSource } from "../services/CloudflareCredentialSource.ts";
import type { CloudflareProvisionClient } from "../services/CloudflareProvisionClient.ts";
import type { D1MigrationTransport } from "../services/D1MigrationsService.ts";
import { R2BucketWiper } from "../services/R2BucketWiper.ts";
import { StoragePlaceholderService } from "../services/StoragePlaceholderService.ts";
import { WranglerApi } from "../services/WranglerApi.ts";
import type {
  ExportDbOptions,
  InfraContext,
  InfraLoginOptions,
  InfraState,
} from "./InfraAdapter.ts";
import {
  type WorkerCloudflareCredential,
  WorkerCloudflareAdapter,
} from "./WorkerCloudflareAdapter.ts";

/**
 * Cloudflare Workers adapter, for `alepha deploy` on a laptop or in CI.
 *
 * ## A Node shell over `WorkerCloudflareAdapter` (#E75)
 *
 * The upload, the Durable Object lifecycle, the module and asset sets, the
 * bindings and the queue consumers are the parent's: the code Lore deploys
 * with, so there is one Cloudflare path. This class keeps only what needs
 * Node or the developer's own account:
 *
 * - the credential, from `CloudflareCredentialSource` (`CLOUDFLARE_API_TOKEN`
 *   first, wrangler only for an interactive login), set with the inherited
 *   `use()` at each entry point;
 * - `dist/` as the root the inherited `deploy` reads, and the secrets read
 *   from `.env.<env>`;
 * - the non-prebuilt `build` (spawns `alepha build`) and `migrate` (`alepha
 *   db migrations`, the Postgres path);
 * - the dev database export and the R2 wipe with `S3mini`;
 * - `inspect` and the name-derived `teardown`, which the parent refuses.
 */
export class CloudflareAdapter extends WorkerCloudflareAdapter {
  static override readonly id = "cloudflare";
  static override readonly options = cloudflareEnvironmentOptionsSchema;

  protected readonly shell = $inject(ShellProvider);
  protected readonly envUtils = $inject(EnvUtils);
  protected readonly wrangler = $inject(WranglerApi);
  protected readonly credentials = $inject(CloudflareCredentialSource);
  protected readonly runner = $inject(Runner);
  protected readonly placeholders = $inject(StoragePlaceholderService);
  protected readonly r2Wiper = $inject(R2BucketWiper);
  protected readonly options = $store(infraOptions);
  protected readonly dbOptions = $store(dbOptions);

  /**
   * Resolve the Postgres `DATABASE_URL` from `.env.{env}` (or `process.env`)
   * when pointing at external Postgres; `undefined` otherwise.
   */
  protected override async postgresUrl(
    ctx?: InfraContext<CloudflareEnvironmentOptions>,
  ): Promise<string | undefined> {
    const envVars = ctx
      ? await this.envUtils.parseEnv(ctx.root, [`.env.${ctx.env}`])
      : {};
    const dbUrl = envVars.DATABASE_URL ?? process.env.DATABASE_URL;
    if (!dbUrl) {
      return undefined;
    }
    // Loaded here, not at the top: the CLI never evaluates the ORM at boot.
    const { DatabaseUrlParser } = await import("alepha/orm");
    return new DatabaseUrlParser().isPostgres(dbUrl) ? dbUrl : undefined;
  }

  protected override async postgresSchema(
    ctx?: InfraContext<CloudflareEnvironmentOptions>,
  ): Promise<string | undefined> {
    const envVars = ctx
      ? await this.envUtils.parseEnv(ctx.root, [`.env.${ctx.env}`])
      : {};
    return envVars.POSTGRES_SCHEMA ?? process.env.POSTGRES_SCHEMA;
  }

  protected override adoptHyperdriveByName(): boolean {
    return true;
  }

  /**
   * The credential this environment runs under: the run's token, its account
   * and the environment's jurisdiction. See `CloudflareCredentialSource`.
   */
  protected async credentialFor(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
  ): Promise<WorkerCloudflareCredential> {
    const { credential } = await this.credentials.resolve({
      root: ctx.root,
      accountId: ctx.options.accountId,
      jurisdiction: ctx.options.jurisdiction,
    });
    return credential;
  }

  /**
   * Put this environment's credential in effect, through the inherited
   * `use()`, and answer the provisioning client it opens.
   *
   * ⚠️ Called at each entry point rather than once: `alepha infra` runs one
   * command per process, but `orchestrator.up()` runs five steps on this one
   * instance, and the parent's state is per credential. The credential source
   * resolves once per run, so a repeat costs nothing.
   */
  protected async provisionerFor(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
  ): Promise<CloudflareProvisionClient> {
    this.ensureCredential(await this.credentialFor(ctx));
    return this.provisioner();
  }

  /**
   * The D1 migration transport for this environment's database, which is
   * the provisioning client (`alepha infra db baseline mark` drives it).
   */
  public async d1Transport(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
  ): Promise<D1MigrationTransport> {
    return await this.provisionerFor(ctx);
  }

  protected async runShell(
    command: string,
    options: Parameters<ShellProvider["run"]>[1] = {},
  ) {
    return await this.shell.run(command, options);
  }

  // -------------------------------------------------------------------------
  // authenticate
  // -------------------------------------------------------------------------

  /**
   * Hands off to `wrangler login`, which owns Cloudflare credentials.
   *
   * Deliberately not reimplemented: wrangler already stores, refreshes and
   * scopes the token, and Cloudflare opens its device grant to first-party
   * clients only (folio #F1374). `--device` is passed through for SSH
   * sessions and containers with no browser.
   */
  override async login(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
    options: InfraLoginOptions = {},
  ): Promise<void> {
    await run({
      name: options.device ? "wrangler login --device" : "wrangler login",
      handler: async () => {
        await this.wrangler.ensureInstalled(ctx.root);
        await this.wrangler.login({ device: options.device });
        this.credentials.reset();
      },
    });
  }

  override async logout(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    await run({
      name: "wrangler logout",
      handler: async () => {
        await this.wrangler.ensureInstalled(ctx.root);
        await this.wrangler.logout(ctx.root);
        this.credentials.reset();
      },
    });
  }

  /**
   * Settle the run's credential, token and account both.
   *
   * ⚠️ With `CLOUDFLARE_API_TOKEN` set, wrangler is neither called nor
   * installed. Without it, wrangler's stored login is read once; and only on
   * a TTY does a missing one start `wrangler login`. See
   * `CloudflareCredentialSource`.
   */
  override async authenticate(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    await run({
      name: "authenticate",
      handler: async () => {
        await this.credentials.resolve({
          root: ctx.root,
          accountId: ctx.options.accountId,
          jurisdiction: ctx.options.jurisdiction,
        });
      },
    });
  }

  // -------------------------------------------------------------------------
  // build
  // -------------------------------------------------------------------------

  /**
   * Fill in resource ids that `provision()` would have set, by looking up what
   * already exists on the account.
   *
   * `provision()` and `build()` share process state, so a full `alepha
   * deploy` had the ids in hand. The granular commands (`alepha infra build`,
   * `alepha infra deploy`) never call provision, so those fields were empty and the
   * generated `wrangler.jsonc` silently came out with no D1 binding  -  or a KV
   * binding with an empty id  -  and the deploy shipped a worker with no
   * database. Nothing failed; the worker just 500'd on first query.
   *
   * Lookup only: this never creates anything (that is `provision`'s job). A
   * resource the app needs but the account does not have is a hard error, not
   * a silently missing binding.
   */
  protected async resolveExistingResourceIds(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
  ): Promise<void> {
    const d1Name = ctx.naming.d1();
    const hyperdriveName = ctx.naming.hyperdrive();
    const kvName = ctx.naming.kv(ctx.options.jurisdiction);
    const hasMatchingD1 =
      this.provisionedResources.d1?.name === d1Name &&
      Boolean(this.provisionedResources.d1.id);
    const hasMatchingHyperdrive =
      this.provisionedResources.hyperdrive?.name === hyperdriveName &&
      Boolean(this.provisionedResources.hyperdrive.id);
    const needsDatabase =
      ctx.resources.hasDatabase && !hasMatchingD1 && !hasMatchingHyperdrive;
    const needsKV =
      ctx.resources.hasKV && this.provisionedResources.kv?.name !== kvName;
    if (!needsDatabase && !needsKV) {
      // Nothing to look up, so no credential: `alepha infra build` of an app
      // with no resources stays offline.
      return;
    }
    const api = await this.provisionerFor(ctx);

    if (ctx.resources.hasDatabase && !hasMatchingD1 && !hasMatchingHyperdrive) {
      if (await this.isPostgres(ctx)) {
        const found = (await api.listHyperdrive()).find(
          (it) => it.name === hyperdriveName,
        );
        if (!found) {
          throw new AlephaError(
            `Hyperdrive config '${hyperdriveName}' does not exist. Run 'alepha deploy' before building.`,
          );
        }
        this.provisionedResources.hyperdrive = {
          name: hyperdriveName,
          id: found.id,
        };
        this.provisioned.HYPERDRIVE_ID = found.id;
      } else {
        const found = (await api.listD1()).find((it) => it.name === d1Name);
        if (!found) {
          throw new AlephaError(
            `D1 database '${d1Name}' does not exist. Run 'alepha deploy' before building.`,
          );
        }
        this.provisionedResources.d1 = { name: d1Name, id: found.uuid };
        this.provisioned.DATABASE_URL = `d1://${d1Name}:${found.uuid}`;
      }
    }

    if (ctx.resources.hasKV && this.provisionedResources.kv?.name !== kvName) {
      const found = (await api.listKV()).find((it) => it.title === kvName);
      if (!found) {
        throw new AlephaError(
          `KV namespace '${kvName}' does not exist. Run 'alepha deploy' before building.`,
        );
      }
      this.provisionedResources.kv = { name: kvName, id: found.id };
      this.provisioned.CLOUDFLARE_KV_NAME = kvName;
      this.provisioned.CLOUDFLARE_KV_ID = found.id;
    }
  }

  override async build(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    await this.resolveExistingResourceIds(ctx);
    const appDir = ctx.root;

    const env: Record<string, string> = {};
    const envVars = await this.envUtils.parseEnv(ctx.root, [`.env.${ctx.env}`]);

    if (envVars.R2_BUCKET_NAME) {
      env.R2_BUCKET_NAME = envVars.R2_BUCKET_NAME;
    }

    if (envVars.CLOUDFLARE_ANALYTICS_DATASET) {
      env.CLOUDFLARE_ANALYTICS_DATASET = envVars.CLOUDFLARE_ANALYTICS_DATASET;
    }

    if (ctx.resources.hasDatabase) {
      const hyperdriveName = ctx.naming.hyperdrive();
      const dbName = ctx.naming.d1();
      if (
        this.provisionedResources.hyperdrive?.name === hyperdriveName &&
        this.provisionedResources.hyperdrive.id
      ) {
        env.HYPERDRIVE_ID = this.provisionedResources.hyperdrive.id;
        const pgSchema = envVars.POSTGRES_SCHEMA ?? process.env.POSTGRES_SCHEMA;
        if (pgSchema) {
          env.POSTGRES_SCHEMA = pgSchema;
        }
      } else if (
        this.provisionedResources.d1?.name === dbName &&
        this.provisionedResources.d1.id
      ) {
        env.DATABASE_URL = `d1://${dbName}:${this.provisionedResources.d1.id}`;
      }
    }

    if (ctx.resources.hasBucket) {
      env.R2_BUCKET_NAME ??= ctx.naming.r2();
    }

    if (ctx.resources.hasAnalytics) {
      env.CLOUDFLARE_ANALYTICS_DATASET ??= ctx.naming.analytics();
    }

    if (ctx.resources.hasKV) {
      const kvName = ctx.naming.kv(ctx.options.jurisdiction);
      env.CLOUDFLARE_KV_NAME = kvName;
      if (this.provisionedResources.kv?.name === kvName) {
        env.CLOUDFLARE_KV_ID = this.provisionedResources.kv.id;
      }
    }

    if (ctx.resources.hasQueue) {
      env.CLOUDFLARE_QUEUE_NAME = ctx.naming.queue(ctx.options.jurisdiction);
    }

    const host = ctx.options.domain;
    if (host) {
      env.CLOUDFLARE_DOMAIN = host;
      if (ctx.options.aliases?.length) {
        env.CLOUDFLARE_DOMAIN_ALIASES = ctx.options.aliases.join(",");
      }
    }

    if (ctx.options.jurisdiction) {
      env.CLOUDFLARE_JURISDICTION = ctx.options.jurisdiction;
    }

    if (ctx.options.services?.length) {
      env.CLOUDFLARE_SERVICES = JSON.stringify(ctx.options.services);
    }

    if (ctx.prebuilt) {
      await run({
        name: "alepha build --runtime=workerd --prebuilt (in-process)",
        handler: async () => {
          await this.runBuildInProcess(appDir, env);
        },
      });
      return;
    }

    const cmd = "alepha build --runtime=workerd";
    await run({
      name: cmd,
      handler: async () => {
        await this.runShell(cmd, {
          root: appDir,
          env,
        });
      },
    });
  }

  /**
   * Library-embed of `alepha build --runtime=workerd --prebuilt`. Loads the
   * pre-built `dist/manifest.json` through `this.fs`, puts the per-deploy env
   * vars ON THE CONTEXT, then runs `BuildCloudflareTask` against it.
   *
   * `ctx.alepha` is intentionally null  -  in manifest mode the task
   * reads resources/crons/containers from `ctx.manifest` and never
   * dereferences `ctx.alepha`. Same for `entry` and `hasClient`:
   * prebuilt mode skips the bundle tasks; only the wrangler.jsonc /
   * worker-entrypoint emission runs.
   */
  protected async runBuildInProcess(
    root: string,
    env: Record<string, string>,
  ): Promise<void> {
    const manifestPath = this.fs.join(root, "dist", "manifest.json");
    const manifest = await this.manifestReader.read(manifestPath);

    const ctx: BuildTaskContext = {
      // null at runtime  -  task takes the manifest path and never
      // dereferences alepha. Cast keeps the type signature happy.
      alepha: null as unknown as AlephaInstance,
      options: {
        // ⚠️ Declared, and there is no target any more. `BuildCloudflareTask`
        // is triggered by the presence of a workerd SLICE, because a
        // multi-slice build has no single target to name, and this path
        // regenerating `wrangler.jsonc` is a workerd build by definition.
        runtime: ["workerd"],
        runtimes: ["workerd"],
        output: { dist: "dist", public: "public" },
      },
      run: this.runner.run,
      root,
      entry: { root, server: "" },
      hasClient: false,
      manifest,
      flags: { prebuilt: true },
      // ⚠️ On the context, not on `process.env`. This used to SET each value
      // globally for the duration of the call and restore it after, which is
      // fine in a CLI process and a race inside Lore's Worker: two deploys
      // share an isolate, the second call's save captures the FIRST call's
      // values, and the first then finishes by restoring the second's. Nothing
      // about that failure looks like a race.
      //
      // Present means it is the whole environment - see `BuildTask.envOf` -
      // so a prebuilt deploy cannot inherit the host's `DATABASE_URL` for a
      // resource it never provisioned.
      env,
    };

    await this.buildTask.run(ctx);
  }

  // -------------------------------------------------------------------------
  // deploy (Cloudflare API, through WorkerCloudflareAdapter)
  // -------------------------------------------------------------------------

  /**
   * Upload the Worker, with its secrets and variables in the same upload.
   *
   * ## One deploy path (#Q2612)
   *
   * What is Node-side stays here: the artifact check, the secret set read
   * from `.env.<env>`, the declassified values written into the config. The
   * upload itself is `WorkerCloudflareAdapter.deploy` with `dist/` as its
   * root, the code Lore runs: modules scoped by the config's `rules`,
   * bindings, assets with `_headers` / `_redirects`, Durable Object
   * migrations, crons, the custom domain or `workers_dev`, queue consumers.
   * No wrangler process runs.
   *
   * ## ⚠️ One upload, one version, no window
   *
   * Secrets are `secret_text` bindings of the upload itself, first deploy
   * included, so the new build never runs against the previous secret set.
   * The declassified values (`variables`, `PUBLIC_URL`) are written into the
   * deploy config's `vars`, so they are `plain_text` bindings of the same
   * upload.
   *
   * ## ⚠️ Secrets add, they do not replace
   *
   * A secret the upload does not name stays on the Worker: Cloudflare carries
   * secret bindings over from the previous version (measured 2026-10-11, a
   * secret left out of the next upload was still bound to the new version).
   * That is what `wrangler deploy --secrets-file` did too, so a secret the
   * environment stopped declaring, or one set by hand in the dashboard, is
   * kept. Every such secret is named before the upload, so it is visible
   * rather than silently live.
   */
  override async deploy(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<string | undefined> {
    await this.validateDeployArtifact(ctx);
    const credential = await this.credentialFor(ctx);
    const distDir = this.fs.join(ctx.root, "dist");
    const configPath = this.fs.join(distDir, "wrangler.jsonc");
    const { secrets, vars } = await this.resolveSecrets(ctx);

    if (Object.keys(vars).length > 0) {
      await this.writeDeployVars(configPath, vars);
    }
    this.ensureCredential(credential);
    await this.reportUndeclaredSecrets(ctx, secrets, configPath);

    // The parent's upload, with `dist/` as the artifact root.
    this.withSecrets(secrets);
    return await super.deploy({ ...ctx, root: distDir }, run);
  }

  /**
   * Log, by name, every secret the Worker holds that this environment no
   * longer declares, and answer those names.
   *
   * The upload leaves them bound (see {@link deploy}), so this is the only
   * place they surface: a stale credential still readable by the app, or a
   * value set by hand that no `.env` file records.
   *
   * ⚠️ Names only, never a value, and never a failure: a Worker that does not
   * exist yet holds nothing, and a listing that fails must not stop a deploy
   * that would otherwise succeed.
   */
  protected async reportUndeclaredSecrets(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    secrets: Record<string, string>,
    configPath: string,
  ): Promise<string[]> {
    let current: Array<{ name: string; type: string }>;
    try {
      current = await this.provisioner().listSecrets(ctx.naming.worker());
    } catch (error) {
      this.log.debug(
        `Could not list the Worker's current secrets: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
    const config = JSON.parse(await this.fs.readTextFile(configPath)) as {
      vars?: Record<string, unknown>;
    };
    const kept = new Set([
      ...Object.keys(secrets),
      ...Object.keys(config.vars ?? {}),
    ]);
    // `WorkerCloudflareAdapter` derives PUBLIC_URL from the domain itself.
    if (ctx.options.domain) {
      kept.add("PUBLIC_URL");
    }
    const undeclared = current
      .filter((it) => it.type === "secret_text" && !kept.has(it.name))
      .map((it) => it.name)
      .sort();
    if (undeclared.length > 0) {
      this.log.warn(
        `The Worker keeps ${undeclared.length} secret(s) the environment no longer declares: ${undeclared.join(", ")}. A deploy never removes a secret; delete one with \`wrangler secret delete <name> --name ${ctx.naming.worker()}\` or in the dashboard, or declare it in .env.${ctx.env}.`,
      );
    }
    return undeclared;
  }

  /**
   * Refuse incomplete local artifacts before any upload or config write.
   * Granular deployment uploads build output without regenerating it.
   */
  protected async validateDeployArtifact(ctx: InfraContext): Promise<void> {
    try {
      const dist = this.fs.join(ctx.root, "dist");
      const manifest = await this.manifestReader.read(
        this.fs.join(dist, "manifest.json"),
      );
      const slice = manifest.runtimes.find(
        (entry) => entry.runtime === "workerd",
      );
      const config = JSON.parse(
        await this.fs.readTextFile(this.fs.join(dist, "wrangler.jsonc")),
      );
      if (
        !slice?.entry ||
        !(await this.fs.exists(this.fs.join(dist, slice.entry))) ||
        typeof config.main !== "string" ||
        !(await this.fs.exists(this.fs.join(dist, config.main)))
      ) {
        throw new AlephaError(
          "Missing workerd slice or generated worker entry.",
        );
      }
    } catch (error) {
      throw new AlephaError(
        `Cannot deploy the local Cloudflare artifact: ${error instanceof Error ? error.message : String(error)} Build it with alepha build --runtime workerd, or run alepha deploy for the full pipeline.`,
      );
    }
  }

  /**
   * Merge the declassified values into the generated config's `vars`.
   *
   * ⚠️ The file is `build`'s output, regenerated on every `up`, so writing it
   * here changes nothing a later build reads. An explicit value wins over one
   * the build wrote, which is the precedence the post-deploy PATCH had.
   */
  protected async writeDeployVars(
    configPath: string,
    vars: Record<string, string>,
  ): Promise<void> {
    const config = JSON.parse(await this.fs.readTextFile(configPath)) as {
      vars?: Record<string, unknown>;
    };
    config.vars = { ...config.vars, ...vars };
    await this.fs.writeFile(configPath, JSON.stringify(config, null, 2));
  }

  // -------------------------------------------------------------------------
  // secrets (resolved here, sent with the upload by `deploy`)
  // -------------------------------------------------------------------------

  /**
   * Vars that are handled by wrangler bindings or build config.
   * These should not be pushed as secrets.
   *
   * The list itself moved to `../secretKeys.ts` when {@link BayAdapter} needed
   * the same answer; this alias stays because it is what every existing caller
   * names (`infra.ts`'s plan output among them). Same Set, so nothing about
   * this adapter's behaviour changed.
   */
  static readonly EXCLUDED_SECRET_KEYS = SHARED_EXCLUDED_SECRET_KEYS;

  /**
   * Read the build manifest's `variables`: the keys the app declared
   * `secret: false`. Everything else on the allowlist is a secret, so an
   * unreadable manifest encrypts everything.
   */
  protected async readManifestVariables(
    root: string,
  ): Promise<string[] | undefined> {
    return await readManifestVariables(this.fs, root);
  }

  /**
   * What this deploy sends: the encrypted `secrets` and the declassified
   * `vars`, both empty when there is nothing to send.
   *
   * ⚠️ Read by {@link deploy}, which carries both in the one upload. There is
   * no `secrets()` step on this adapter any more; see `deploy`.
   */
  protected async resolveSecrets(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
  ): Promise<{
    secrets: Record<string, string>;
    vars: Record<string, string>;
  }> {
    // The key set: `infra().secrets.keys`, else the manifest's `env` (or the
    // `.env.<env>` keys) unioned with the `.env.<env>.local` keys. Shared with
    // every adapter (`../secretKeys.ts`); the value resolves from
    // `.env.<env>[.local]` first, then `process.env`, so ambient runner vars
    // (PATH, GITHUB_*, ...) can never leak.
    const { keys, envVars } = await resolveSecretKeySet({
      fs: this.fs,
      envUtils: this.envUtils,
      root: ctx.root,
      env: ctx.env,
      keys: this.options?.secrets?.keys,
      extra: this.options?.secrets?.extra,
    });

    // Filter out binding/build vars, VITE_* vars, and empty values. Shared
    // with `BayAdapter` (`../secretKeys.ts`) because it is the security
    // boundary of both: `process.env` is consulted only for a key already on
    // `keys`, so ambient runner vars can never leak.
    const { secrets, undeclared } = selectSecrets({
      keys,
      envVars,
      excluded: CloudflareAdapter.EXCLUDED_SECRET_KEYS,
    });
    if (undeclared.length > 0) {
      this.log.warn(undeclaredSecretsWarning(ctx.env, undeclared));
    }

    // Auto-derive PUBLIC_URL from the configured domain so absolute links
    // (emails, OAuth callbacks, sitemap) resolve at runtime  -  the Worker
    // entrypoint lifts it into `alepha.env` via `loadEnv`. Honors an explicit
    // PUBLIC_URL in `.env.<env>` (already collected above); never overrides it.
    if (!secrets.PUBLIC_URL) {
      const url = this.publicUrl(ctx);
      if (url) {
        secrets.PUBLIC_URL = url;
      }
    }

    if (Object.keys(secrets).length === 0) {
      return { secrets: {}, vars: {} };
    }

    // Split off the keys the app declassified with `secret: false`. They are
    // pushed as `plain_text` bindings instead of `secret_text`: readable in the
    // dashboard, and  -  the point  -  editable there, which a write-only secret is
    // not. Everything not on the list stays encrypted, so a manifest without
    // the field (older artifact, or an app that annotated nothing) behaves
    // exactly as before.
    //
    // The allowlist is intersected rather than trusted wholesale: `variables`
    // is part of the manifest's allowlist, but `keys` may come from
    // `infra().secrets.keys` or `.env.<env>.local` instead, and a key an
    // orchestrator injected is not something the app vouched for.
    const publicKeys = new Set([
      ...CloudflareAdapter.ALWAYS_PUBLIC_KEYS,
      ...((await this.readManifestVariables(ctx.root)) ?? []),
    ]);
    const vars: Record<string, string> = {};
    for (const key of Object.keys(secrets)) {
      if (publicKeys.has(key)) {
        vars[key] = secrets[key];
        delete secrets[key];
      }
    }

    return { secrets, vars };
  }

  /**
   * Public base URL for this deploy, derived from the configured domain.
   * Returns undefined when no domain is set.
   */
  protected publicUrl(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
  ): string | undefined {
    const host = ctx.options.domain;
    if (!host) {
      return undefined;
    }
    return `https://${host}`;
  }

  /**
   * Keys that are plaintext no matter what the app declared.
   *
   * `PUBLIC_URL` cannot go through the `secret: false` route the way every
   * other declassified key does: core carries it on the ambient `Env`
   * interface rather than in an `$env` schema, so it is not in `dump().env`
   * and can never reach the manifest's `variables`. It is also injected by
   * {@link resolveSecrets} itself, derived from the configured domain: a value this
   * adapter made up, which no app schema was ever consulted about.
   *
   * It being public is not a judgement call: it is the address the app answers
   * on, rendered into its own emails, sitemap and OAuth callbacks.
   */
  static readonly ALWAYS_PUBLIC_KEYS: ReadonlySet<string> = new Set([
    "PUBLIC_URL",
  ]);

  // -------------------------------------------------------------------------
  // provision (REST API)
  // -------------------------------------------------------------------------

  /**
   * `db.dialects` from `alepha.config.ts`, which the CLI has loaded; the
   * built manifest's otherwise.
   */
  protected override async keptDialects(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
  ): Promise<Array<"sqlite" | "postgres"> | undefined> {
    if (this.dbOptions.dialects) {
      return configuredDialects(this.dbOptions);
    }
    return super.keptDialects(ctx);
  }

  override async provision(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    // Always reset provisioned state on a new `provision()` call so reusing
    // one adapter across environments on the same account never leaks prior
    // environment resource IDs (#Q5475).
    this.use(await this.credentialFor(ctx));
    await super.provision(ctx, run);
  }

  // -------------------------------------------------------------------------
  // migrate (D1 over the API through D1MigrationsService, or Postgres)
  // -------------------------------------------------------------------------

  override async migrate(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    if (!ctx.resources.hasDatabase) {
      this.migrationsApplied = 0;
      return;
    }

    if (await this.isPostgres(ctx)) {
      if (ctx.prebuilt) {
        await super.migrate(ctx, run);
        return;
      }
      await this.migratePostgres(ctx, run);
      return;
    }

    await this.migrateD1(ctx, run);
  }

  /**
   * What `exportDb` feeds sqlite3 around the dump: one transaction, with
   * the journal and fsync off on the scratch file (#Q3816). The newline
   * before COMMIT ends a dump whose last line has none.
   */
  public static readonly IMPORT_PROLOGUE =
    "PRAGMA journal_mode=OFF;\nPRAGMA synchronous=OFF;\nBEGIN;\n";
  public static readonly IMPORT_EPILOGUE = "\nCOMMIT;\n";

  /**
   * The data root `alepha dev` gives the app, where its SQLite file lives:
   * `DATA_DIR` from the shell, else from `.env` or `.env.development` (later
   * wins), else `node_modules/.alepha`; relative to the project root.
   */
  protected async devDataDir(root: string): Promise<string> {
    const fromFiles = await this.envUtils.parseEnv(root, [
      ".env",
      ".env.development",
    ]);
    const dataDir =
      process.env.DATA_DIR || fromFiles.DATA_DIR || "node_modules/.alepha";
    return dataDir.startsWith("/") || /^[A-Za-z]:[\\/]/.test(dataDir)
      ? dataDir
      : this.fs.join(root, dataDir);
  }

  override async exportDb(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
    options: ExportDbOptions = {},
  ): Promise<void> {
    if (!ctx.resources.hasDatabase) {
      throw new AlephaError(
        "No database detected for this app  -  nothing to export.",
      );
    }
    if (await this.isPostgres(ctx)) {
      throw new AlephaError(
        "Database export currently supports Cloudflare D1 only  -  Postgres/Hyperdrive export (pg_dump) is not implemented yet.",
      );
    }

    const dbName = ctx.naming.d1();
    const tmpDir = this.fs.join(ctx.root, "node_modules", ".alepha");
    const sqlPath = this.fs.join(tmpDir, `${dbName}.sql`);
    // D1 is SQLite  -  the natural local snapshot is the dev DB file that
    // `alepha dev` reads, `<DATA_DIR>/sqlite.db`, so dev runs against a real
    // remote snapshot. DATA_DIR is read as `alepha dev` reads it: the shell
    // first, then `.env` and `.env.development`.
    const dataDir = await this.devDataDir(ctx.root);
    const dbPath = options.output ?? this.fs.join(dataDir, "sqlite.db");

    await this.fs.mkdir(tmpDir, { recursive: true });
    if (!options.output) {
      await this.fs.mkdir(dataDir, { recursive: true });
    }

    // Over D1's export API, like every other D1 call here (#Q2616): with
    // CLOUDFLARE_API_TOKEN set, wrangler is neither installed nor run.
    await run({
      name: `export D1 ${dbName} → ${sqlPath}`,
      handler: async () => {
        const api = await this.provisionerFor(ctx);
        const dump = await api.d1Export(await api.resolveD1Id(dbName));
        await this.fs.writeFile(sqlPath, dump);
      },
    });

    const escaped = await this.escapeNulBytes(sqlPath);
    if (escaped) {
      this.log.warn(
        `Escaped ${escaped} raw NUL byte(s) in the dump  -  sqlite3 would have refused it.`,
      );
    }

    // `sqlite3 <db>` with the dump on stdin aborts if the target already
    // holds a conflicting schema  -  start from a clean file. An argv with the
    // dump as `stdin`, not `sh -c "sqlite3 '<db>' < '<dump>'"`: a path with a
    // quote broke the quoting.
    //
    // The clean file is a scratch one, NOT `dbPath`: sqlite3 commits every
    // statement it parsed before an error, so importing straight into the dev
    // DB meant a single failed export replaced a working database with a
    // silently partial one, and anyone who skimmed the error kept it.
    //
    // One transaction, journal and fsync off (#Q3816): D1's dump has no
    // BEGIN/COMMIT, so each of its INSERTs committed and fsynced alone, and
    // a 140 MB dump took over nine minutes instead of five seconds. The
    // staging file is scratch, so neither the journal nor the syncs protect
    // anything. `-bail` stops at the first error, before the COMMIT, and
    // exits non-zero, so a broken dump never reaches `dbPath`.
    const stagingPath = `${dbPath}.import`;
    await this.fs.rm(stagingPath, { force: true });
    try {
      await run({
        name: `import dump → ${dbPath}`,
        handler: async () => {
          await this.shell.run(["sqlite3", "-bail", stagingPath], {
            stdin: Buffer.concat([
              Buffer.from(CloudflareAdapter.IMPORT_PROLOGUE),
              await this.fs.readFile(sqlPath),
              Buffer.from(CloudflareAdapter.IMPORT_EPILOGUE),
            ]),
          });
        },
      });
      await this.fs.cp(stagingPath, dbPath);
    } finally {
      await this.fs.rm(stagingPath, { force: true });
    }

    if (!options.keepSql) {
      await this.fs.rm(sqlPath, { force: true });
    }

    // The dump carries rows, not objects: every file row now names a blob that
    // is still in R2, so the dev server would 404 once per row. Stand-ins stop
    // that. Skipped when the caller exported somewhere other than the dev DB,
    // since the storage directory only serves the dev server.
    if (options.placeholders !== false && !options.output) {
      await this.placeholders.fill({ dbPath, root: ctx.root });
    }
  }

  /**
   * Replace every raw NUL byte in a SQL dump with the two-character escape
   * `\0`, and report how many there were.
   *
   * The `sqlite3` CLI reads its input as C strings, so a `0x00` anywhere in
   * the dump ends that line early: the `INSERT` is never terminated, the
   * parser runs on into the next line looking for a closing quote, and the
   * syntax error is reported against the FOLLOWING row. One such byte makes a
   * whole export unimportable, and every D1 app is exposed to it, since D1
   * itself stores the byte happily.
   *
   * Escaping rather than stripping: a backslash is not special inside a SQLite
   * string literal, so `\0` is valid SQL and stores the two visible characters
   * that prose carrying a stray NUL almost always meant to carry in the first
   * place. Stripping would lose that silently.
   *
   * Rewrites nothing when the dump is clean, which is the normal case and
   * saves a round trip through tens of megabytes.
   */
  protected async escapeNulBytes(sqlPath: string): Promise<number> {
    const dump = await this.fs.readFile(sqlPath);
    // `latin1`, not the default utf8: this is spliced back into a byte buffer,
    // and the two characters have to stay two bytes.
    const escape = Buffer.from("\\0", "latin1");
    const parts: Array<Uint8Array> = [];
    let start = 0;
    let at = dump.indexOf(0, start);
    while (at !== -1) {
      parts.push(dump.subarray(start, at), escape);
      start = at + 1;
      at = dump.indexOf(0, start);
    }
    if (!parts.length) return 0;
    parts.push(dump.subarray(start));
    await this.fs.writeFile(sqlPath, Buffer.concat(parts));
    return parts.length >> 1;
  }

  protected async migrateD1(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    const dbName = ctx.naming.d1();
    this.ensureCredential(await this.credentialFor(ctx));

    if (!ctx.prebuilt) {
      await run({
        name: "check d1 migrations",
        handler: async () => {
          const migrationsDir = this.fs.join(ctx.root, "migrations", "sqlite");
          const d1Id =
            this.provisionedResources.d1?.name === dbName
              ? this.provisionedResources.d1.id
              : undefined;
          const dbUrl = d1Id ? `d1://${dbName}:${d1Id}` : `d1://${dbName}`;
          const env = { DATABASE_URL: dbUrl };

          if (await this.fs.exists(migrationsDir)) {
            await this.runShell(
              `alepha db migrations check --mode ${ctx.env}`,
              { resolve: true, env },
            );
          } else {
            await this.runShell(
              `alepha db migrations create --mode ${ctx.env}`,
              { resolve: true, env },
            );
          }
        },
      });
    }

    // Apply directly from `migrations/sqlite` via the inherited transport,
    // which reuses `provisionedResources.d1.id` without a redundant `listD1()`
    // or copying/deleting `dist/migrations` (#Q5475).
    await super.migrate(ctx, run);
  }

  protected async migratePostgres(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    await run({
      name: "migrate postgres",
      handler: async () => {
        const envVars = await this.envUtils.parseEnv(ctx.root, [
          `.env.${ctx.env}`,
        ]);

        const env: Record<string, string> = {
          DATABASE_URL: envVars.DATABASE_URL ?? process.env.DATABASE_URL!,
        };

        const pgSchema = envVars.POSTGRES_SCHEMA ?? process.env.POSTGRES_SCHEMA;
        if (pgSchema) {
          env.POSTGRES_SCHEMA = pgSchema;
        }

        await this.runShell(`alepha db migrations apply --mode ${ctx.env}`, {
          resolve: true,
          env,
        });
      },
    });
  }

  // -------------------------------------------------------------------------
  // inspect (REST API)
  // -------------------------------------------------------------------------

  /**
   * What exists for this environment, found by the names it derives.
   *
   * ⚠️ Overrides a deliberate refusal. The parent refuses because Lore holds
   * a LENT credential and must not reason by name about an account it does
   * not own; `alepha infra status` runs against your own account at your own
   * typing, which is the case the refusal leaves to this class.
   */
  override async inspect(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<InfraState> {
    const api = await this.provisionerFor(ctx);
    const state: InfraState = {
      workers: [],
      databases: [],
      buckets: [],
      kvNamespaces: [],
      queues: [],
      secrets: [],
    };

    const tasks: Array<{ name: string; handler: () => Promise<void> }> = [];

    // Workers
    {
      const name = ctx.naming.worker();

      tasks.push({
        name: `inspect worker (${name})`,
        handler: async () => {
          try {
            const deployment = await this.deployer().activeDeployment(name);
            if (deployment) {
              state.workers.push({
                name,
                exists: true,
                version: deployment.versionId,
                tag: deployment.tag,
                createdAt: deployment.createdAt,
              });
            } else {
              state.workers.push({ name, exists: false });
            }
          } catch {
            state.workers.push({ name, exists: false });
          }
        },
      });
    }

    // Database
    const needsDB = ctx.resources.hasDatabase;
    if (needsDB) {
      if (await this.isPostgres(ctx)) {
        const hdName = ctx.naming.hyperdrive();
        tasks.push({
          name: `inspect hyperdrive (${hdName})`,
          handler: async () => {
            const configs = await api.listHyperdrive();
            const existing = configs.find((c) => c.name === hdName);
            state.databases.push({
              name: hdName,
              exists: !!existing,
              id: existing?.id,
              detail: existing?.origin.host,
            });
          },
        });
      } else {
        const dbName = ctx.naming.d1();
        tasks.push({
          name: `inspect d1 (${dbName})`,
          handler: async () => {
            const databases = await api.listD1();
            const existing = databases.find((db) => db.name === dbName);
            state.databases.push({
              name: dbName,
              exists: !!existing,
              id: existing?.uuid,
            });
          },
        });
      }
    }

    // R2
    const needsBucket = ctx.resources.hasBucket;
    if (needsBucket) {
      const bucketName = ctx.naming.r2();
      tasks.push({
        name: `inspect r2 (${bucketName})`,
        handler: async () => {
          const buckets = await api.listR2();
          const existing = buckets.find((b) => b.name === bucketName);
          state.buckets.push({
            name: bucketName,
            exists: !!existing,
            id: existing?.creation_date,
          });
        },
      });
    }
    if (ctx.resources.hasKV) {
      const kvName = ctx.naming.kv(ctx.options.jurisdiction);
      tasks.push({
        name: `inspect kv (${kvName})`,
        handler: async () => {
          const namespaces = await api.listKV();
          const existing = namespaces.find((ns) => ns.title === kvName);
          state.kvNamespaces.push({
            name: kvName,
            exists: !!existing,
            id: existing?.id,
          });
        },
      });
    }
    if (ctx.resources.hasQueue) {
      const queueName = ctx.naming.queue(ctx.options.jurisdiction);
      const names = [queueName, this.dlqName(queueName)];
      tasks.push({
        name: `inspect queue (${names.join(", ")})`,
        handler: async () => {
          const queues = await api.listQueues();
          for (const name of names) {
            const existing = queues.find((q) => q.queue_name === name);
            state.queues.push({
              name,
              exists: !!existing,
              id: existing?.queue_id,
            });
          }
        },
      });
    }

    // Secrets
    const envVars = await this.envUtils.parseEnv(ctx.root, [`.env.${ctx.env}`]);
    const expectedSecrets = Object.keys(envVars).filter(
      (key) =>
        envVars[key] &&
        !CloudflareAdapter.EXCLUDED_SECRET_KEYS.has(key) &&
        !key.startsWith("VITE_"),
    );

    if (expectedSecrets.length > 0) {
      const workerName = ctx.naming.worker();
      tasks.push({
        name: "inspect secrets",
        handler: async () => {
          try {
            const deployed = await api.listSecrets(workerName);
            const deployedNames = new Set(deployed.map((s) => s.name));
            for (const key of expectedSecrets) {
              state.secrets.push({
                name: key,
                deployed: deployedNames.has(key),
              });
            }
          } catch {
            for (const key of expectedSecrets) {
              state.secrets.push({ name: key, deployed: false });
            }
          }
        },
      });
    }

    await run(tasks);

    return state;
  }

  // -------------------------------------------------------------------------
  // teardown (REST API)
  // -------------------------------------------------------------------------

  /**
   * Delete everything this environment's names derive, data included.
   *
   * ⚠️ Overrides a deliberate refusal. The parent tears down only what a
   * deploy recorded (`teardownRecorded`), because on a lent host a name
   * can belong to somebody else's database. `alepha infra down` runs against
   * your own account, behind a typed confirmation, which is exactly the
   * name-derived delete the parent leaves to this class.
   */
  override async teardown(
    ctx: InfraContext<CloudflareEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    const api = await this.provisionerFor(ctx);
    // Whether or not the app has a job queue: it may consume one it declared
    // itself, and Cloudflare deletes no Worker that consumes any (#Q6485). A
    // failure is said only when the Worker then stays: an app that consumes
    // none may well run under a token without the Queues permission.
    const worker = ctx.naming.worker();
    let refusals: string[] = [];
    await run({
      name: `unbind queue consumers of ${worker}`,
      handler: async () => {
        try {
          refusals = await this.unbindQueueConsumers(api, worker);
        } catch (error) {
          refusals = [error instanceof Error ? error.message : String(error)];
        }
      },
    });

    // Delete workers
    await run({
      name: `delete worker ${worker}`,
      handler: async () => {
        try {
          await api.deleteWorker(worker);
        } catch (error) {
          if (refusals.length > 0) {
            this.log.warn(
              `Failed to unbind queue consumers: ${refusals.join("; ")}`,
            );
          }
          this.log.warn(
            `Failed to delete worker ${worker}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
    });
    if (ctx.resources.hasQueue) {
      // The queue, then its dead-letter queue, which `provision` made beside
      // it. `deleteQueue` resolves the name and is quiet when it is gone.
      for (const name of [
        ctx.naming.queue(ctx.options.jurisdiction),
        this.dlqName(ctx.naming.queue(ctx.options.jurisdiction)),
      ]) {
        await run({
          name: `delete queue ${name}`,
          handler: async () => {
            try {
              await api.deleteQueue(name);
            } catch (error) {
              this.log.warn(
                `Failed to delete queue ${name}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          },
        });
      }
    }
    if (ctx.resources.hasKV) {
      const name = ctx.naming.kv(ctx.options.jurisdiction);
      await run({
        name: `delete kv ${name}`,
        handler: async () => {
          try {
            const namespaces = await api.listKV();
            const existing = namespaces.find((ns) => ns.title === name);
            if (!existing) {
              this.log.debug(`KV namespace ${name} not found  -  skipping.`);
              return;
            }
            await api.deleteKV(existing.id);
          } catch (error) {
            this.log.warn(
              `Failed to delete kv ${name}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        },
      });
    }

    // Delete R2 bucket. An empty bucket is removed by the REST DELETE
    // directly; only a non-empty one needs an S3 wipe first. Crucially the
    // wipe is NOT a precondition of the delete  -  a wipe that can't run (no
    // creds) must never strand an otherwise-deletable bucket.
    const needsBucket = ctx.resources.hasBucket;
    if (needsBucket) {
      const name = ctx.naming.r2();
      await run({
        name: `delete r2 ${name}`,
        handler: async () => {
          try {
            await this.r2Wiper.deleteBucket(
              api,
              name,
              ctx.options.jurisdiction,
            );
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            if (this.r2Wiper.isMissingBucketError(msg)) {
              this.log.debug(`Bucket ${name} not found  -  skipping.`);
            } else {
              this.log.warn(`Failed to delete r2 ${name}: ${msg}`);
            }
          }
        },
      });
    }

    // Delete D1 or Hyperdrive
    const needsDB = ctx.resources.hasDatabase;
    if (needsDB) {
      if (await this.isPostgres(ctx)) {
        const name = ctx.naming.hyperdrive();
        await run({
          name: `delete hyperdrive ${name}`,
          handler: async () => {
            try {
              const configs = await api.listHyperdrive();
              const existing = configs.find((c) => c.name === name);
              if (!existing) {
                this.log.debug(`Hyperdrive ${name} not found  -  skipping.`);
                return;
              }
              await api.deleteHyperdrive(existing.id);
            } catch (error) {
              this.log.warn(
                `Failed to delete hyperdrive ${name}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          },
        });
      } else {
        const name = ctx.naming.d1();
        await run({
          name: `delete d1 ${name}`,
          handler: async () => {
            try {
              const databases = await api.listD1();
              const existing = databases.find((db) => db.name === name);
              if (!existing) {
                this.log.debug(`D1 database ${name} not found  -  skipping.`);
                return;
              }
              await api.deleteD1(existing.uuid);
            } catch (error) {
              this.log.warn(
                `Failed to delete d1 ${name}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          },
        });
      }
    }
  }

  // Resource helpers extracted to `WorkerCloudflareAdapter` (`dlqName`) and
  // `R2BucketWiper` (#Q5475).
}
