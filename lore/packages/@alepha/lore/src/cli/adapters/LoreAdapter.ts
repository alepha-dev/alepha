import { $inject, $store, AlephaError } from "alepha";
import {
  BAY_OWNED_SECRET_KEYS,
  EXCLUDED_SECRET_KEYS,
  InfraAdapter,
  type InfraContext,
  type InfraState,
  infraOptions,
  resolveSecretKeySet,
  selectSecrets,
  undeclaredSecretsWarning,
} from "alepha/cli/infra-lib";
import { EnvUtils, type RunnerMethod } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import {
  type LoreEnvironmentOptions,
  loreEnvironmentOptionsSchema,
} from "../schemas/loreEnvironmentOptions.ts";
import { LoreArtifactPusher } from "../services/LoreArtifactPusher.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreDeployer, type LoreInstance } from "../services/LoreDeployer.ts";
import { LoreDeviceLogin } from "../services/LoreDeviceLogin.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import { LoreSecretsService } from "../services/LoreSecretsService.ts";

/**
 * `alepha infra` deploying through Lore: an environment written
 * `lore({ project })` in `alepha.config.ts`.
 *
 * It fits the pipeline every adapter runs - authenticate, provision, build,
 * migrate, deploy, secrets - the way the Cloudflare and Bay adapters do, with
 * its secrets riding the deploy. What differs is where the work happens: the
 * machine builds and pushes an artifact, and Lore places it, on the target the
 * copy is lent, with the secrets Lore keeps sealed.
 *
 * ## ⚠️ One deploy, two front doors
 *
 * Every step is a {@link LoreDeployer} (or {@link LoreSecretsService}) call,
 * the same services `lore deploy` runs. This class is the order they go in and
 * nothing else, so the two cannot drift.
 *
 * ## ⚠️ No promotion here
 *
 * `up` always builds what is in the working tree and places it, as `latest`.
 * Deploying a stored tag without building is `lore deploy --tag`, and stays
 * there.
 *
 * ## ⚠️ Declared in `AlephaLoreDeploy`, never beside the commands
 *
 * `infra()` registers this class when the config loads, which registers the
 * module declaring it. That module is services-only, so the `alepha` binary
 * gains an adapter and not a single `lore` verb.
 */
export class LoreAdapter extends InfraAdapter<LoreEnvironmentOptions> {
  static readonly id = "lore";
  static readonly options = loreEnvironmentOptionsSchema;

  /**
   * `false`: the host owns the host, not `alepha.config.ts`. `up` reports
   * the URL Lore answers the run with instead.
   */
  override readonly controlsDomain = false;

  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly envUtils = $inject(EnvUtils);
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly deployer = $inject(LoreDeployer);
  protected readonly artifacts = $inject(LoreArtifactPusher);
  protected readonly sealed = $inject(LoreSecretsService);
  protected readonly device = $inject(LoreDeviceLogin);
  protected readonly platform = $store(infraOptions);

  /**
   * The tag `up` builds and pushes: the mutable one. A pinned tag is a
   * release, and a release is cut and promoted with `lore`, not rebuilt here.
   */
  public static readonly TAG = "latest";

  /**
   * Each environment's resolved project id and copy, found by `provision` and
   * read by `build` and `deploy`. Keyed by project, app and env, so two
   * environments in one run never share an entry.
   */
  protected readonly targets = new Map<
    string,
    { project: string; projectId: number; instance: LoreInstance }
  >();

  /**
   * Never prompts: `up` runs in CI. `LORE_API_KEY`, else the stored login,
   * refreshed if it expired, else an error naming both fixes.
   */
  async authenticate(
    ctx: InfraContext<LoreEnvironmentOptions>,
    _run: RunnerMethod,
  ): Promise<void> {
    this.configure(ctx);
    await this.client.authorization();
  }

  /**
   * The device-code flow `lore login` runs, against this environment's Lore.
   */
  override async login(
    ctx: InfraContext<LoreEnvironmentOptions>,
    _run: RunnerMethod,
  ): Promise<void> {
    this.configure(ctx);
    await this.device.login({ remember: false });
  }

  override async logout(
    ctx: InfraContext<LoreEnvironmentOptions>,
    _run: RunnerMethod,
  ): Promise<void> {
    this.configure(ctx);
    await this.device.logout();
  }

  /**
   * Find the copy this environment deploys to, creating it on a first `up`.
   *
   * ## ⚠️ Why creating is safe here when `lore deploy` refuses
   *
   * `lore deploy` refuses a missing copy because a typo in its free `--env`
   * flag would create one nobody meant. `alepha deploy --env prdo` never
   * reaches Lore: the orchestrator refuses any env that is not a key of
   * `alepha.config.ts`. So the names this can create are exactly the committed
   * config, and committing an environment key is the explicit act the refusal
   * exists to require.
   *
   * Only a 404 creates: a 403, a revoked key or an unreachable Lore is thrown
   * as it is, and never becomes a copy.
   */
  override async provision(
    ctx: InfraContext<LoreEnvironmentOptions>,
    _run: RunnerMethod,
  ): Promise<void> {
    await this.target(ctx, { create: true });
  }

  /**
   * Build the runtime the copy runs on, then push it as `latest`.
   *
   * The build is `alepha build` run by THIS binary as a subprocess, never
   * `npx alepha` (which could resolve a different version) and never a
   * reimplementation. With `--prebuilt`, `dist/` is already what ships, so
   * only the push runs.
   */
  async build(
    ctx: InfraContext<LoreEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<void> {
    const { project, projectId, instance } = await this.target(ctx);
    if (ctx.prebuilt) {
      await this.artifacts.push({
        root: ctx.root,
        project,
        app: ctx.project,
        tag: LoreAdapter.TAG,
        run,
      });
      return;
    }
    await this.deployer.buildAndPush({
      project,
      projectId,
      app: ctx.project,
      env: ctx.env,
      tag: LoreAdapter.TAG,
      root: ctx.root,
      run,
      instance,
      alepha: this.alephaCommand(),
    });
  }

  /**
   * Push the secrets, then start the run and follow it to its end.
   *
   * ⚠️ Secrets first, and a refused one stops the deploy before the run
   * starts: a build that boots without a secret it needs fails at boot, where
   * the reason is much harder to read.
   */
  async deploy(
    ctx: InfraContext<LoreEnvironmentOptions>,
    run: RunnerMethod,
  ): Promise<string | undefined> {
    const { projectId, instance } = await this.target(ctx);
    const label = `${ctx.project}/${ctx.env}`;
    const destination = await this.deployer.destinationOf(projectId, instance);
    // The instance, always: the log is where a deploy that went to the
    // wrong Lore shows (#Q4777).
    const lore = this.client.instance();
    this.log.info(
      `Deploying ${label} through Lore at ${lore.url} (${lore.from})${destination ? `, to ${destination}` : ""}`,
    );

    await run({
      name: `seal secrets for ${label}`,
      handler: async () => {
        await this.pushSecrets(
          ctx,
          projectId,
          instance.id,
          this.deployer.deploysToBay(instance),
        );
      },
    });

    let url: string | undefined;
    await run({
      name: `deploy ${label}`,
      handler: async () => {
        const started = await this.deployer.start(
          projectId,
          instance.id,
          LoreAdapter.TAG,
        );
        const finished = await this.deployer.follow(projectId, started.id);
        if (finished.status !== "succeeded") {
          throw new AlephaError(
            finished.error ||
              `The deploy of ${ctx.project}@${LoreAdapter.TAG} to ${label} ended ${finished.status}.`,
          );
        }
        url = finished.url;
      },
    });
    return url;
  }

  /**
   * Nothing to do here, and that is deliberate rather than missing: the
   * secrets went into Lore in {@link deploy}, before the run started. Pushing
   * them after the run would boot the new build without them.
   */
  override async secrets(
    _ctx: InfraContext<LoreEnvironmentOptions>,
    _run: RunnerMethod,
  ): Promise<void> {}

  /**
   * The copy, in the shape `alepha infra status` prints for every adapter.
   *
   * Lore owns the resources behind a copy and does not list them to a client,
   * so the one row is the copy itself: its name on the host, what it runs
   * and where. The secrets are the keys of its sealed set, never a value.
   */
  async inspect(
    ctx: InfraContext<LoreEnvironmentOptions>,
    _run: RunnerMethod,
  ): Promise<InfraState> {
    const project = this.configure(ctx);
    const projectId = await this.projects.resolve(project);
    const instance = await this.deployer.findInstance(
      projectId,
      ctx.project,
      ctx.env,
    );
    const state: InfraState = {
      workers: [],
      databases: [],
      buckets: [],
      kvNamespaces: [],
      queues: [],
      secrets: [],
    };
    const name = `${ctx.project}/${ctx.env}`;
    if (!instance) {
      state.workers.push({
        name,
        exists: false,
        detail: "not a deployed copy of this project",
      });
      return state;
    }

    const where = instance.machine?.slug
      ? ` on machine '${instance.machine.slug}'`
      : instance.account?.name
        ? ` on account '${instance.account.name}'`
        : "";
    state.workers.push({
      name: instance.resourceName || name,
      exists: true,
      id: instance.id,
      tag: instance.version,
      createdAt: instance.updatedAt,
      detail: `${instance.url ?? "no address yet"}${where}${instance.ephemeral ? ", ephemeral" : ""}`,
    });
    for (const key of await this.sealed.keys({
      projectId,
      instanceId: instance.id,
    })) {
      state.secrets.push({ name: key, deployed: true });
    }
    return state;
  }

  /**
   * Tear the copy down, after reading what it would take with it.
   *
   * ## ⚠️ The blast radius is read, not assumed
   *
   * A copy that is not **ephemeral** loses its Worker, queue and cache, and
   * keeps its database and bucket: the next `up` rebuilds everything it lost.
   * For it, `infra down`'s own gate (type the env, or `--yes`) is the gate,
   * and the `app/env` confirmation Lore's endpoint requires is written here.
   *
   * An ephemeral copy loses its database and its bucket too, with no backup,
   * and the flag was set when it was created, possibly by somebody else. It is
   * refused before anything is removed, whatever `--yes` says and whatever the
   * env is called (a `tmp*` env skips the platform prompt): the command it
   * names is the one whose confirmation is typed on purpose, and a written one
   * here would make that confirmation meaningless exactly where the data is.
   */
  async teardown(
    ctx: InfraContext<LoreEnvironmentOptions>,
    _run: RunnerMethod,
  ): Promise<void> {
    const project = this.configure(ctx);
    const projectId = await this.projects.resolve(project);
    const label = `${ctx.project}/${ctx.env}`;
    const instance = await this.deployer.findInstance(
      projectId,
      ctx.project,
      ctx.env,
    );
    if (!instance) {
      this.log.info(
        `${label} is not a deployed copy of this project. Nothing to remove.`,
      );
      return;
    }

    if (instance.ephemeral) {
      throw new AlephaError(
        `${label} is EPHEMERAL: tearing it down also deletes its database and its bucket, and there is no backup. \`alepha infra down\` will not do that, even with --yes. Run \`lore apps destroy --app ${ctx.project} --env ${ctx.env} --confirm ${label}\` to destroy it.`,
      );
    }

    const result = await this.deployer.destroy(
      projectId,
      ctx.project,
      ctx.env,
      label,
    );
    this.deployer.report(result, label);
  }

  /**
   * The project, and the origin applied, for this environment.
   *
   * `LORE_PROJECT` and `LORE_URL` win over the config, so CI needs no edit to a
   * committed file. Named by neither, the project is the one the directory
   * names (#Q6177): `lore.json`'s, else the `name` in `package.json`. The
   * instance is `LORE_URL`, `lore({ url })`, `lore.json`, then
   * `https://lore.alepha.app`.
   */
  protected configure(ctx: InfraContext<LoreEnvironmentOptions>): string {
    // Never the last `lore login`: a deploy goes where the config, the
    // environment or the directory says, not where someone signed in last.
    this.client.forDeploy(ctx.options.url);
    const project =
      this.client.projectFromEnv() ??
      (ctx.options.project || this.client.directoryProject()?.project);
    if (!project) {
      throw new AlephaError(
        `Environment "${ctx.env}" names no Lore project. Give package.json the project's name, or name another with lore({ project: "<slug>" }) in alepha.config.ts, lore.json or LORE_PROJECT.`,
      );
    }
    return project;
  }

  /**
   * This environment's project id and copy, resolved once per run.
   */
  protected async target(
    ctx: InfraContext<LoreEnvironmentOptions>,
    options: { create?: boolean } = {},
  ): Promise<{ project: string; projectId: number; instance: LoreInstance }> {
    const project = this.configure(ctx);
    const key = `${project}\u0000${ctx.project}\u0000${ctx.env}`;
    const known = this.targets.get(key);
    if (known) {
      return known;
    }
    const projectId = await this.projects.resolve(project);
    // Created only from `provision`, the step `up` runs first. A granular
    // `infra build` or `infra deploy` on a missing copy is refused,
    // with `lore deploy`'s own message.
    const instance = ctx.options.stack
      ? await this.deployer.memberInstance(
          projectId,
          ctx.project,
          ctx.env,
          ctx.options.stack,
          options.create ?? false,
        )
      : options.create
        ? ((await this.deployer.findInstance(
            projectId,
            ctx.project,
            ctx.env,
          )) ??
          (await this.deployer.createInstance(projectId, ctx.project, ctx.env)))
        : await this.deployer.loadInstance(projectId, ctx.project, ctx.env);
    const target = { project, projectId, instance };
    this.targets.set(key, target);
    return target;
  }

  /**
   * The app's secrets into the copy's sealed set.
   *
   * The key set is the one every adapter resolves (`resolveSecretKeySet`):
   * `infra().secrets.keys`, else the manifest's `env` (or the `.env.<env>`
   * keys) plus the `.env.<env>.local` keys, each value from the file first and
   * then `process.env`. Additive: a key Lore holds that this set lacks is left
   * alone. `SIGIL_KEY` is never written, and a name Lore reserves is dropped
   * here rather than refused there.
   *
   * Known cost, accepted: a stale local `.env.<env>` can overwrite a value set
   * in the Lore UI. The alternative is worse: a repository moving from
   * `cloudflare()` to `lore()` would deploy with no secrets and fail at boot.
   */
  protected async pushSecrets(
    ctx: InfraContext<LoreEnvironmentOptions>,
    projectId: number,
    instanceId: string,
    onBay = false,
  ): Promise<void> {
    // On a machine, Bay writes these into every instance itself,
    // and Lore refuses a stored copy of one, which failed the whole deploy of
    // a freshly scaffolded app over its APP_SECRET (#Q3158's walk). Dropped
    // here, as `BayAdapter` drops them, and named so nobody wonders why.
    const excluded: ReadonlySet<string> = onBay
      ? new Set([...EXCLUDED_SECRET_KEYS, ...BAY_OWNED_SECRET_KEYS])
      : EXCLUDED_SECRET_KEYS;
    const { keys, envVars } = await resolveSecretKeySet({
      fs: this.fs,
      envUtils: this.envUtils,
      root: ctx.root,
      env: ctx.env,
      keys: this.platform?.secrets?.keys,
      extra: this.platform?.secrets?.extra,
    });
    const { secrets, undeclared } = selectSecrets({
      keys,
      envVars,
      excluded,
    });
    if (undeclared.length > 0) {
      this.log.warn(undeclaredSecretsWarning(ctx.env, undeclared));
    }
    if (onBay) {
      const owned = keys.filter(
        (key) =>
          BAY_OWNED_SECRET_KEYS.has(key.toUpperCase()) &&
          !EXCLUDED_SECRET_KEYS.has(key.toUpperCase()),
      );
      if (owned.length > 0) {
        this.log.info(
          `Not sealing ${owned.join(", ")} for ${ctx.project}/${ctx.env}: the machine's Bay writes ${owned.length === 1 ? "it" : "them"} itself.`,
        );
      }
    }
    const pairs = this.sealed.importable(secrets, `.env.${ctx.env}`, {
      reserved: excluded,
    });
    if (pairs.length === 0) {
      this.log.info(
        `No secret to seal for ${ctx.project}/${ctx.env}; Lore keeps what it has.`,
      );
      return;
    }

    const { set, refused } = await this.sealed.push(
      { projectId, instanceId },
      pairs,
    );
    this.log.info(
      `Sealed ${set.length} secret${set.length === 1 ? "" : "s"} for ${ctx.project}/${ctx.env}: ${set.join(", ")}`,
    );
    if (refused.length > 0) {
      throw new AlephaError(
        `Lore refused ${refused.length} secret(s), so nothing was deployed: ${refused.join("; ")}`,
      );
    }
  }

  /**
   * How to run the `alepha` binary that is running now: its runtime and its
   * entry script, quoted for the shell.
   */
  protected alephaCommand(): string {
    const quote = (it: string) => JSON.stringify(it);
    const script = process.argv[1];
    return script
      ? `${quote(process.execPath)} ${quote(script)}`
      : quote(process.execPath);
  }
}
