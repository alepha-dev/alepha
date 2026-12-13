import type {
  AccountController,
  ProjectHostController,
  ProjectMachineController,
} from "@lore/core/api";
import type {
  AppController,
  DeployController,
  StackController,
} from "@lore/ship/api";
import { $inject, AlephaError } from "alepha";
import type { RunnerMethod } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { isHttpError } from "alepha/server";
import { $client } from "alepha/server/links";
import { ShellProvider } from "alepha/system";

import {
  type LentHost,
  LoreHostChoice,
} from "../../client/services/LoreHostChoice.ts";
import { LoreArtifactPusher } from "./LoreArtifactPusher.ts";
import { LoreClientService } from "./LoreClientService.ts";

/**
 * One deployed copy of an app, as the deploy path reads it.
 */
export interface LoreInstance {
  id: string;
  hostId?: string;
  /**
   * The account the copy deploys through instead of a host (#Q4959): a
   * Cloudflare account, so a Workers build.
   */
  accountId?: string;
  account?: { name?: string; provider?: string };
  /**
   * The machine the copy deploys to instead of a host (#Q5091): it runs
   * the TypeScript Bay, so a Node build, deployed the way a Bay host is.
   */
  machineId?: string;
  /**
   * The stack environment this copy is a member of, when it is one: it then
   * deploys through it, on that environment's host (#Q2703).
   */
  stackEnvironmentId?: string;
  stack?: { id: string; name: string; environmentId: string; env: string };
  ephemeral?: boolean;
  /**
   * The address Lore serves the copy at, once a deploy has given it one.
   */
  url?: string;
  /**
   * The name the host knows the copy by.
   */
  resourceName?: string;
  /**
   * The tag of the copy's newest successful deploy: what it runs.
   */
  version?: string;
  host?: { slug?: string; type?: string };
  /**
   * The hosts a Bay copy answers on, as set from Lore; absent leaves them
   * to Bay.
   */
  domains?: string[];
  updatedAt?: string;
}

/**
 * What a teardown removed, kept and failed to remove, in Lore's own words.
 */
export interface LoreDestroyResult {
  removed: string[];
  kept: string[];
  failed: Array<{ resource: string; message: string }>;
}

/**
 * The deploy path of the `lore` CLI, with no command in it: load the copy,
 * resolve the runtime its host accepts, build and push, start a run and
 * follow it, and tear a copy down.
 *
 * ## ⚠️ Why this is a service and not the commands' bodies
 *
 * `lore deploy` and the infra adapter (`lore()` in `alepha.config.ts`) are
 * one deploy with two front doors. Left in `AppsCommand`, the adapter would
 * either reach into a command object or grow a second implementation, and two
 * deploys drift. The commands keep what is theirs: flag parsing, refusals worded
 * for a terminal, and output.
 *
 * ## ⚠️ The client never names a host
 *
 * No host id on the wire. It names a project, an app and an environment;
 * Lore resolves the rest from the `app_instances` row. A client that can name
 * its own host can deploy into somebody else's cloud account - folio #96
 * named that hole, and `DeployGate` is the server half.
 *
 * ## ⚠️ Not `@alepha/lore/client`'s `LoreDeployService`
 *
 * That one is the Worker-safe client: path-addressed so its `.d.ts` names no
 * private type, `LORE_API_KEY` only, no token store and no log streaming. This
 * one keeps the typed `$client` and the laptop's login. Two clients with
 * different constraints is a known cost.
 */
export class LoreDeployer {
  protected readonly log = $logger();
  protected readonly shell = $inject(ShellProvider);
  protected readonly client = $inject(LoreClientService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly artifacts = $inject(LoreArtifactPusher);

  /**
   * ⚠️ Declared after `client`: a field initializer reading another field sees
   * `undefined` if that field is declared below it.
   */
  protected readonly apps = $client<AppController>(this.client.scope());
  protected readonly hosts = $client<ProjectHostController>(
    this.client.scope(),
  );
  protected readonly machines = $client<ProjectMachineController>(
    this.client.scope(),
  );
  protected readonly accounts = $client<AccountController>(this.client.scope());
  protected readonly deploys = $client<DeployController>(this.client.scope());
  protected readonly stacks = $client<StackController>(this.client.scope());

  /**
   * The tag a build carries when nobody names one.
   *
   * `latest` is `ArtifactService.MUTABLE_TAG`: the one tag whose bytes may
   * change, and replacing it in place IS the retention policy. Every other tag
   * is write-once.
   */
  public static readonly DEFAULT_TAG = "latest";

  /**
   * The statuses a deploy run stops at, matching `deployments.status`.
   */
  protected static readonly TERMINAL = ["succeeded", "failed", "cancelled"];

  /**
   * How often the follower asks, and how long it is willing to wait.
   *
   * ⚠️ The timeout is a CLIENT giving up, never a deploy being cancelled. The
   * run keeps going server-side, so the message says where to look rather than
   * pretending anything was stopped.
   */
  protected static readonly POLL_INTERVAL_MS = 2_000;
  protected static readonly FOLLOW_TIMEOUT_MS = 15 * 60 * 1_000;

  /**
   * How many polls in a row may fail before the follower gives up.
   *
   * A deploy runs on Lore, not here: a dropped connection while asking how it
   * goes (a reset from the edge, seen in CI as `read ECONNRESET`) says nothing
   * about the deploy, so one failed poll must not fail it. An HTTP answer from
   * Lore below 500 is Lore's word and is never retried.
   */
  protected static readonly FOLLOW_MAX_MISSES = 5;

  /**
   * Which build target an artifact's runtime implies.
   *
   * ⚠️ **The `node` row is an inference, not a lookup.** A manifest carries a
   * RUNTIME and never a target, and `runtime: node` is producible by `bare`
   * and by `docker` alike. `bare` is chosen because epic #1 removed the
   * container and `buildManifest`'s own doc describes the node case as "spawn
   * a process against a directory with no entry point".
   * **If Bay ever consumes a docker image, this table is where that changes.**
   */
  public static readonly TARGET_FOR_RUNTIME: Record<string, string> = {
    workerd: "cloudflare",
    node: "bare",
    bun: "bare",
    static: "static",
  };

  /**
   * Which runtime each target asks `alepha build` for.
   *
   * ⚠️ **`alepha build` has no `--target` any more**: the build is described
   * by what it produces, so the CLI translates its own vocabulary into a
   * runtime on the way out. A TARGET names a deploy destination - a host
   * type - which is a different question from which slice to link, and the
   * two only happen to line up one-to-one today.
   */
  public static readonly RUNTIME_FOR_TARGET: Record<string, string> = {
    cloudflare: "workerd",
    bare: "node",
    docker: "node",
    static: "static",
  };

  /**
   * The copy, read as it is: a 404 and every other failure are thrown as the
   * client raised them.
   */
  public async readInstance(
    projectId: number,
    app: string,
    env: string,
  ): Promise<LoreInstance> {
    return (await this.apps.getApp({
      params: { projectId, app, env },
    })) as LoreInstance;
  }

  /**
   * The copy, or `undefined` when Lore says there is none.
   *
   * ⚠️ Only a 404 is "none". An expired key, an unreachable Lore or a 403 are
   * different problems, rethrown, and must never be read as "missing" by a
   * caller that would create the copy on that answer.
   */
  public async findInstance(
    projectId: number,
    app: string,
    env: string,
  ): Promise<LoreInstance | undefined> {
    try {
      const instance = await this.readInstance(projectId, app, env);
      return instance?.id ? instance : undefined;
    } catch (error) {
      if (isHttpError(error, 404)) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * The copy, or a refusal saying where to make one.
   *
   * ## ⚠️ A missing instance is refused, never created
   *
   * `app_instances` is unique on `(projectId, app, env)` and `AppService`
   * lowercases and pattern-checks each half, so `--env Production` normalises
   * onto an existing row while `--env prod` does not. The near-miss is the case
   * that matters: creating a deploy target as a side effect of a typo is how
   * `acem` gets deployed to, and epic #30 accepted the typo cost precisely
   * because creation is always an explicit act.
   */
  public async loadInstance(
    projectId: number,
    app: string,
    env: string,
  ): Promise<LoreInstance> {
    const instance = await this.findInstance(projectId, app, env);
    if (instance) {
      return instance;
    }
    throw new AlephaError(
      `${app}/${env} is not a deployed copy of this project, so there is nowhere to deploy it. Create it on the project's Apps page, or with the \`app_instance_create\` MCP tool - naming one here would not make it exist.`,
    );
  }

  /**
   * Whether a copy deploys to a Bay machine: a stack member always does (a
   * stack runs on Bay alone), anything else when its host is a `bay`.
   * Read from the hosts lent to the project, the list the build step reads
   * the runtime from.
   */
  public async deploysToBay(
    projectId: number,
    instance: LoreInstance,
  ): Promise<boolean> {
    if (instance.stackEnvironmentId || instance.machineId) {
      return true;
    }
    if (!instance.hostId) {
      return false;
    }
    const lent = await this.hosts.listProjectHosts({
      params: { projectId },
    });
    return (lent?.items ?? []).some(
      (it: { id: string; type?: string }) =>
        it.id === instance.hostId && it.type === "bay",
    );
  }

  /**
   * Where a copy deploys, in words, for the line every deploy prints
   * (#Q3172): the host is chosen once, when the copy is created, and
   * reused silently after, so the deploy says it.
   */
  public async destinationOf(
    projectId: number,
    instance: LoreInstance,
  ): Promise<string | undefined> {
    if (instance.stackEnvironmentId) {
      return undefined;
    }
    if (instance.accountId) {
      return `account '${instance.account?.name ?? instance.accountId}'`;
    }
    if (instance.machineId) {
      const listed = await this.machines.listMachines({
        params: { projectId },
      });
      const slug = (listed?.items ?? []).find(
        (it: { id: string; slug?: string }) => it.id === instance.machineId,
      )?.slug;
      return `machine '${slug ?? instance.machineId}'`;
    }
    if (!instance.hostId) {
      return undefined;
    }
    const lent = await this.hosts.listProjectHosts({
      params: { projectId },
    });
    const slug = (lent?.items ?? []).find(
      (it: { id: string; slug?: string }) => it.id === instance.hostId,
    )?.slug;
    return slug ? `host '${slug}'` : undefined;
  }

  /**
   * Replace the domains a Bay copy answers on, applied by the deploy that
   * follows: Lore sends them with every deploy to the machine, which
   * replaces its list, canonical first (#Q3796).
   *
   * Refused for a copy that is not on a Bay host: a Cloudflare copy's
   * address is its custom domain, set when it is created, and a stack member
   * answers on its environment's routes.
   */
  public async setDomains(
    projectId: number,
    instance: LoreInstance & { app: string; env: string },
    domains: string[],
  ): Promise<LoreInstance> {
    if (
      instance.stackEnvironmentId ||
      (instance.host?.type !== "bay" && !instance.machineId)
    ) {
      throw new AlephaError(
        `--domain sets the domains of a copy on a Bay host or a machine, and ${instance.app}/${instance.env} is ${instance.stackEnvironmentId ? "a stack member, which answers on its environment's routes" : "not on one"}.`,
      );
    }
    return (await this.apps.updateApp({
      params: { projectId, app: instance.app, env: instance.env },
      body: { domains },
    })) as LoreInstance;
  }

  /**
   * Create the copy, on the host the shared rule picks.
   *
   * ⚠️ `lore deploy` never calls this: its `--env` is free text, and a typo
   * there must not become a copy. A caller whose env names come from a
   * committed file (the infra adapter) may.
   *
   * Created with nothing optional: no domain (the host owns the host), not
   * ephemeral (a copy made this way keeps its data, which `infra down`
   * relies on), and no sigil (the deploy mints one from the manifest). Two
   * calls, because `createApp` takes no host: pointing the row at one is a
   * separate, validated act. The host is the one lent to the project, and
   * several lent are refused before the first call (#Q3144), so nothing is
   * created when Lore has not been told which.
   */
  public async createInstance(
    projectId: number,
    app: string,
    env: string,
  ): Promise<LoreInstance> {
    const lent = await this.hosts.listProjectHosts({
      params: { projectId },
    });
    const hosts = (lent?.items ?? []) as LentHost[];
    // With no host lent, the project's deploy account takes it (#Q4959):
    // its default for `deploy`, else the only one serving it.
    const account =
      hosts.length === 0 ? await this.deployAccountOf(projectId) : undefined;
    const chosen = account
      ? undefined
      : LoreHostChoice.pick(hosts, undefined, `${app}/${env}`);

    const created = (await this.apps.createApp({
      params: { projectId },
      body: { app, env },
    })) as LoreInstance & { app: string; env: string };
    const linked = (await this.apps.updateApp({
      params: { projectId, app: created.app, env: created.env },
      body: account ? { accountId: account.id } : { hostId: chosen?.id },
    })) as LoreInstance;

    // On its own line: a first deploy made something that outlives it.
    this.log.info(
      account
        ? `Created ${app}/${env} on account '${account.name}'`
        : `Created ${app}/${env} on host '${chosen?.slug}'`,
    );
    return linked;
  }

  /**
   * The account a new copy deploys through when no host is lent: the
   * project's default for `deploy`, else the only account serving it.
   * Undefined when there is none, or several and no default, so the host
   * refusal names what to do.
   */
  protected async deployAccountOf(
    projectId: number,
  ): Promise<{ id: string; name: string } | undefined> {
    // A server older than accounts, or a key without `account:read`, has
    // none to offer: the host refusal then says what to do.
    const items = await this.accounts
      .listAccounts({
        params: { projectId },
        query: { capability: "deploy" },
      })
      .then((it) => it.items)
      .catch(() => []);
    const usable = items.filter((it) => it.status !== "revoked");
    // Only a default set by hand: `defaultFor` also names the oldest
    // account when none is set, which would pick between several silently.
    const chosen =
      usable.find((it) => it.defaultSetFor?.includes("deploy")) ??
      (usable.length === 1 ? usable[0] : undefined);
    return chosen ? { id: chosen.id, name: chosen.name } : undefined;
  }

  /**
   * Every copy of every app in the project.
   */
  /**
   * The copy `app/env` as a member of stack `stackName`'s environment `env`,
   * made so when it is not (#Q2703): created when `create` allows and it is
   * missing, then attached. The stack and its environment must exist; a
   * stack's first deploy (`lore stack deploy`) is what creates an environment.
   */
  public async memberInstance(
    projectId: number,
    app: string,
    env: string,
    stackName: string,
    create: boolean,
  ): Promise<LoreInstance> {
    const { items } = await this.stacks.listStacks({ params: { projectId } });
    const stack = items.find((it) => it.name === stackName);
    if (!stack) {
      throw new AlephaError(
        `This project has no stack named ${stackName}. Create it with \`lore stack create --file compose.yml --host <host>\`.`,
      );
    }
    const environment = stack.environments.find((e) => e.env === env);
    if (!environment) {
      throw new AlephaError(
        `Stack ${stackName} has no environment ${env}. Deploy the stack there once: \`lore stack deploy --env ${env}\`.`,
      );
    }
    let instance = await this.findInstance(projectId, app, env);
    if (!instance) {
      if (!create) {
        return await this.loadInstance(projectId, app, env);
      }
      await this.apps.createApp({ params: { projectId }, body: { app, env } });
      this.log.info(`Created ${app}/${env} in ${stackName}/${env}`);
      instance = await this.readInstance(projectId, app, env);
    }
    if (instance.stackEnvironmentId !== environment.id) {
      await this.stacks.attachStackMember({
        params: { projectId, stackId: stack.id, environmentId: environment.id },
        body: { instanceId: instance.id },
      });
      instance = await this.readInstance(projectId, app, env);
    }
    return instance;
  }

  public async listInstances(
    projectId: number,
  ): Promise<Array<LoreInstance & { app: string; env: string }>> {
    const { items } = await this.apps.listApps({ params: { projectId } });
    return items as Array<LoreInstance & { app: string; env: string }>;
  }

  /**
   * The build target one copy implies.
   *
   * The chain needs no new column: `(project, app, env)` names an
   * `app_instances` row, its `hostId` names a host, the host's TYPE
   * decides the accepted runtimes, and the runtime decides the target.
   */
  public async targetForInstance(
    projectId: number,
    app: string,
    env: string,
    instance:
      | {
          hostId?: string;
          accountId?: string;
          machineId?: string;
          stackEnvironmentId?: string;
        }
      | undefined,
  ): Promise<string> {
    // A stack member runs where its stack does, and only a Bay runs stacks:
    // the node build, whatever the copy's own (absent) host would say. A
    // machine runs the TypeScript Bay (#Q5091), the same build.
    if (instance?.stackEnvironmentId || instance?.machineId) {
      return LoreDeployer.TARGET_FOR_RUNTIME.node;
    }
    // An account deploys Workers: a Cloudflare account is the only provider
    // serving `deploy` (#Q4959).
    if (instance?.accountId) {
      return LoreDeployer.TARGET_FOR_RUNTIME.workerd;
    }
    if (!instance?.hostId) {
      // ⚠️ Refused, not fallen back on. Building every target for an
      // environment that names no host produces bytes nobody asked for and
      // hides the real problem, which is that the copy has nowhere to deploy.
      throw new AlephaError(
        `${app}/${env} has no host, account or machine, so there is nothing to say what it can run. Choose one on its Settings tab, or pass --target.`,
      );
    }

    const lent = await this.hosts.listProjectHosts({
      params: { projectId },
    });
    const host = lent?.items?.find(
      (it: { id: string }) => it.id === instance.hostId,
    ) as { acceptedRuntimes?: string[]; type?: string } | undefined;
    const runtime = host?.acceptedRuntimes?.[0];
    if (!runtime) {
      throw new AlephaError(
        `Could not tell what ${app}/${env} can run. Its host is not lent to this project any more, or Lore did not say what it accepts.`,
      );
    }

    const target = LoreDeployer.TARGET_FOR_RUNTIME[runtime];
    if (!target) {
      throw new AlephaError(
        `${app}/${env} runs \`${runtime}\`, which this CLI has no build target for.`,
      );
    }
    return target;
  }

  /**
   * One `alepha build`, as a subprocess.
   *
   * ⚠️ **It runs `alepha build`. It does not reimplement it.** There is no
   * second build path to drift, because there is no second build path, and
   * Vite stays out of the `lore` binary's own graph.
   *
   * ⚠️ **No env-specific value is passed, ever.** The command line carries a
   * runtime and nothing else: that is what keeps two envs on one host type
   * byte-identical, which is the property promotion depends on.
   *
   * ⚠️ **No target means a bare `alepha build`**, so the workspace's own
   * `build.runtime` decides. Passing a runtime there would override the config
   * with a guess.
   *
   * When a target IS named, its runtime is said out loud even where it matches
   * the default: a manifest naming the wrong one lands the push under the
   * wrong identity, and the artifact's `(app, tag, runtime)` key makes that a
   * silent overwrite rather than an error.
   *
   * `alepha` is how the `alepha` binary is invoked: `npx alepha` from the
   * `lore` binary, the running binary itself from inside `alepha infra`.
   */
  public async buildOnce(
    root: string,
    target: string,
    alepha = "npx alepha",
  ): Promise<void> {
    if (!target) {
      await this.shell.run(`${alepha} build`, { root });
      return;
    }
    const runtime = LoreDeployer.RUNTIME_FOR_TARGET[target] ?? "node";
    await this.shell.run(`${alepha} build --runtime ${runtime}`, { root });
  }

  /**
   * Build the target the copy's host accepts, then push it.
   *
   * ⚠️ **It builds ONE target, straight into `dist/`.** `WorkspacePacker` tars
   * the whole of `dist/`, so anything else left in there rides inside the
   * artifact.
   */
  public async buildAndPush(input: {
    project: string;
    projectId: number;
    app: string;
    env: string;
    tag: string;
    root: string;
    run: RunnerMethod;
    instance: { hostId?: string; accountId?: string; machineId?: string };
    runtime?: "node" | "bun" | "workerd" | "static";
    alepha?: string;
  }): Promise<void> {
    if (input.runtime) {
      const runtime = input.runtime;
      await input.run({
        name: `build ${runtime}`,
        handler: async () => {
          await this.shell.run(
            `${input.alepha ?? "npx alepha"} build --runtime ${runtime}`,
            { root: input.root },
          );
        },
      });
    } else {
      const target = await this.targetForInstance(
        input.projectId,
        input.app,
        input.env,
        input.instance,
      );

      await input.run({
        name: `build ${target}`,
        handler: async () => {
          await this.buildOnce(input.root, target, input.alepha);
        },
      });
    }

    await this.artifacts.push({
      root: input.root,
      project: input.project,
      app: input.app,
      tag: input.tag,
      run: input.run,
    });
  }

  /**
   * Ask Lore to start a run.
   *
   * ⚠️ The body carries a tag and, when the operator overrode it, whether this
   * copy should have a sigil. It never carries a host.
   *
   * ⚠️ `sigil` is forwarded ONLY when it was actually given. Absent is a
   * meaningful third state on the server - "do what the build declares" - so
   * sending `false` for an unset flag would silently disable that detection.
   */
  public async start(
    projectId: number,
    instanceId: string,
    tag: string,
    sigil?: boolean,
    runtime?: "node" | "bun" | "workerd" | "static",
  ): Promise<{ id: string; status: string }> {
    const firstAttemptAt = this.dateTime.nowMillis();
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.deploys.startDeploy({
          params: { projectId, instanceId },
          body: {
            tag,
            ...(sigil === undefined ? {} : { sigil }),
            ...(runtime === undefined ? {} : { runtime }),
          },
        });
      } catch (error) {
        // ⚠️ The reason in words, not a status code. Every refusal on this path
        // is written to be read by somebody who often cannot fix it themselves,
        // so the message is the deliverable. An HTTP answer, 5xx included, is
        // Lore's word and is never retried.
        if (isHttpError(error)) {
          throw new AlephaError(error.message);
        }
        const reason = error instanceof Error ? error.message : String(error);
        if (attempt >= LoreDeployer.START_MAX_ATTEMPTS) {
          throw new AlephaError(
            `Could not start the deploy of ${tag}: the connection to Lore was reset ${attempt} times (${reason}). Lore may still have started it: look at the copy's Deploy tab before running this again.`,
          );
        }
        this.log.warn(
          `The connection to Lore was reset while starting the deploy (${reason}); checking whether it started.`,
        );
        await this.dateTime.wait(LoreDeployer.START_RETRY_DELAY_MS);
        const landed = await this.startedSince(
          projectId,
          instanceId,
          tag,
          firstAttemptAt,
        );
        if (landed) {
          this.log.info(`Lore had started it: following deploy ${landed.id}.`);
          return landed;
        }
      }
    }
  }

  /**
   * How many times `start` asks Lore to start a run, and how long it waits
   * between two attempts.
   *
   * ⚠️ `startDeploy` does not dedupe: every call queues a run. A connection
   * reset can land after Lore received the POST and only the answer was lost,
   * so a retry first looks for a run of this tag started since the first
   * attempt (`startedSince`) and follows it rather than starting a second
   * one. Seen in CI (#Q3903): a reset from the edge on the start failed a
   * whole deploy while the follower, which already retries, was never reached.
   */
  protected static readonly START_MAX_ATTEMPTS = 3;
  protected static readonly START_RETRY_DELAY_MS = 2_000;

  /**
   * The run of `tag` on this copy created at or after `since`, when one is
   * there: what a start whose answer was lost left behind.
   *
   * ⚠️ `since` is this machine's clock and `createdAt` Lore's. A CI runner and
   * Lore are both NTP-synced, so the gap is far below the time a deploy takes;
   * an idempotency key honoured by Lore would be exact even when two runs of
   * one tag race, but changes the API, and was not worth it for this failure.
   *
   * A failed lookup is answered as "none": the attempt that follows is the
   * next chance, and its own reset is counted.
   */
  protected async startedSince(
    projectId: number,
    instanceId: string,
    tag: string,
    since: number,
  ): Promise<{ id: string; status: string } | undefined> {
    let items: Array<{
      id?: string;
      tag?: string;
      status?: string;
      createdAt?: string;
    }>;
    try {
      const listed = await this.deploys.listDeployments({
        params: { projectId, instanceId },
      });
      items = (listed?.items ?? []) as typeof items;
    } catch {
      return undefined;
    }
    const found = items.find((it) => {
      const createdAt = Date.parse(it.createdAt ?? "");
      return it.tag === tag && Number.isFinite(createdAt) && createdAt >= since;
    });
    return found
      ? { id: found.id ?? "", status: found.status ?? "" }
      : undefined;
  }

  /**
   * Follow one run, printing its log as it arrives.
   *
   * ⚠️ The log is the SERVER's, printed verbatim and never composed here: a
   * secret this process holds must not reach a record every member of the
   * project can read. It is bounded by `DeployRegistry.MAX_LOG_LINES`.
   */
  public async follow(
    projectId: number,
    deploymentId: string,
  ): Promise<{ status: string; error?: string; url?: string }> {
    const startedAt = this.dateTime.nowMillis();
    let printed = 0;
    let misses = 0;

    for (;;) {
      let row: {
        status?: string;
        error?: string;
        url?: string;
        log?: Array<{ text: string }>;
      };
      try {
        row = (await this.deploys.getDeployment({
          params: { projectId, deploymentId },
        })) as typeof row;
        misses = 0;
      } catch (error) {
        // A status below 500 is Lore refusing; 5xx and no status at all are
        // the way there failing.
        const status = isHttpError(error)
          ? ((error as { status?: number }).status ??
            (error as { data?: { status?: number } }).data?.status ??
            500)
          : 500;
        const answered = status < 500;
        misses += 1;
        if (answered || misses > LoreDeployer.FOLLOW_MAX_MISSES) {
          throw error;
        }
        this.log.warn(
          `Could not read deploy ${deploymentId} (${error instanceof Error ? error.message : String(error)}); asking again.`,
        );
        await this.dateTime.wait(LoreDeployer.POLL_INTERVAL_MS);
        continue;
      }

      const log = row?.log ?? [];
      for (const line of log.slice(printed)) {
        this.log.info(line.text);
      }
      printed = log.length;

      const status = row?.status ?? "";
      if (LoreDeployer.TERMINAL.includes(status)) {
        return { status, error: row?.error, url: row?.url };
      }

      if (
        this.dateTime.nowMillis() - startedAt >
        LoreDeployer.FOLLOW_TIMEOUT_MS
      ) {
        throw new AlephaError(
          `Stopped following deploy ${deploymentId} after 15 minutes. It is still running - watch it on the copy's Deploy tab.`,
        );
      }

      await this.dateTime.wait(LoreDeployer.POLL_INTERVAL_MS);
    }
  }

  /**
   * Remove the copy's Worker, queue and cache (and, for an ephemeral copy, its
   * database and bucket), confirmed by the copy's own `app/env`.
   *
   * On a Bay host Lore queues a `remove` for the machine instead (#Q3153),
   * and this follows it: `done` is reported as the instance removed, `failed`
   * as a failed resource, so both callers report a Bay copy the way they
   * report a Cloudflare one. Its data is always kept: nothing on the wire can
   * delete it.
   *
   * ⚠️ Answers Lore's result as it is, `failed` included: whether a failed
   * resource is an error is the caller's to say, and both callers say it is.
   */
  public async destroy(
    projectId: number,
    app: string,
    env: string,
    confirm: string,
  ): Promise<LoreDestroyResult> {
    const result = (await this.apps.destroyAppResources({
      params: { projectId, app, env },
      body: { confirm },
    })) as LoreDestroyResult & {
      removal?: { command: { id: string }; host: string };
    };
    if (!result.removal) {
      return result;
    }
    const { command, host } = result.removal;
    const outcome = await this.followRemoval(projectId, app, env, command.id);
    if (outcome.reason) {
      this.log.info(outcome.reason);
    }
    return outcome.status === "done"
      ? {
          removed: [`the instance on ${host}`],
          kept: result.kept,
          failed: [],
        }
      : {
          removed: [],
          kept: result.kept,
          failed: [
            {
              resource: `the instance on ${host}`,
              message: outcome.reason ?? "the machine refused it",
            },
          ],
        };
  }

  /**
   * How long a terminal waits for a Bay to run a removal: the machine's own
   * budget for it, plus a delivery over a live connection.
   */
  protected static readonly REMOVAL_TIMEOUT_MS = 3 * 60 * 1_000;

  /**
   * Follow one queued removal until the machine says `done` or `failed`.
   *
   * ⚠️ Giving up is the CLIENT giving up: the command stays queued and runs
   * when the machine connects, so the message says so rather than pretending
   * anything was cancelled.
   */
  protected async followRemoval(
    projectId: number,
    app: string,
    env: string,
    commandId: string,
  ): Promise<{ status: string; reason?: string }> {
    const startedAt = this.dateTime.nowMillis();
    for (;;) {
      const row = (await this.apps.getAppRemoval({
        params: { projectId, app, env, commandId },
      })) as { status?: string; reason?: string };
      if (row?.status === "done" || row?.status === "failed") {
        return { status: row.status, reason: row.reason };
      }
      if (
        this.dateTime.nowMillis() - startedAt >
        LoreDeployer.REMOVAL_TIMEOUT_MS
      ) {
        throw new AlephaError(
          `The removal of ${app}/${env} is queued but its machine has not run it yet (${row?.status ?? "pending"}). It runs when the machine connects; the host's Commands tab shows it.`,
        );
      }
      await this.dateTime.wait(LoreDeployer.POLL_INTERVAL_MS);
    }
  }

  /**
   * Say what a teardown did, and fail on anything it could not do.
   *
   * The `kept` line is printed on every run: the point of a teardown that
   * keeps the data is that the data survives it, and an operator who assumes
   * otherwise will go looking for a backup that was never needed. A resource
   * in `failed` is an error, never swallowed, so a partial teardown exits
   * non-zero.
   */
  public report(result: LoreDestroyResult, label: string): void {
    this.log.info(
      result.removed.length > 0
        ? `Removed ${result.removed.join(", ")} for ${label}`
        : `Nothing left to remove for ${label}`,
    );
    if (result.kept.length > 0) {
      this.log.info(`Kept: ${result.kept.join(", ")}`);
    }
    for (const failure of result.failed) {
      this.log.warn(`${failure.resource} was not removed: ${failure.message}`);
    }
    if (result.failed.length > 0) {
      throw new AlephaError(
        `${result.failed.length} resource(s) could not be removed. What did go is no longer recorded, so running this again retries only the rest.`,
      );
    }
  }

  /**
   * What the operator is about to lose, in the refusal that asks them to
   * confirm.
   *
   * ⚠️ An **ephemeral** copy loses its database and its bucket, and that is the
   * one fact a person needs before typing the name. It is read rather than
   * assumed: the flag was set when the copy was created, possibly by somebody
   * else, possibly months ago.
   *
   * Best-effort. A read that fails must not stop somebody destroying a copy -
   * it just means the warning is the generic one.
   */
  public async destroyWarning(
    projectId: number,
    app: string,
    env: string,
  ): Promise<string> {
    try {
      const instance = await this.readInstance(projectId, app, env);
      if (instance.host?.type === "bay") {
        return `\n\nOn its Bay this stops serving ${app}/${env} and unregisters it; its database, uploads and .env are kept on the machine. To delete them too, run \`bay remove --purge\` on the machine instead: Lore never asks for that.`;
      }
      return instance.ephemeral
        ? `\n\n⚠️  ${app}/${env} is EPHEMERAL: this also deletes its database and its bucket, and there is no backup.`
        : `\n\nIts database and bucket are kept; the Worker, queue and cache go.`;
    } catch {
      return "";
    }
  }
}
