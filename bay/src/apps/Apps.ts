import { createHash, randomBytes } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  type MachineAppOutcome,
  machineAppDeployPayloadSchema,
  machineAppLogsPayloadSchema,
  machineAppPayloadSchema,
  machineAppScalePayloadSchema,
} from "@lore/core/machine";
import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { RE2JS } from "re2js";

import { Backups } from "../backups/Backups.ts";
import { HostChangeNotifier } from "../backups/HostChangeNotifier.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { ControlRefusal, ControlServer } from "../control/ControlServer.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { InFlight } from "../daemon/InFlight.ts";
import { Ledger } from "../daemon/Ledger.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import { type CommandContext, MachineLink } from "../link/MachineLink.ts";
import { Stacks } from "../stacks/Stacks.ts";
import {
  AppDeployer,
  type DeployResult,
  SECRET_MINTED,
  type ImageDeployOptions,
  type ImageDeployResult,
  instanceDir,
  swapRelease,
} from "./AppDeployer.ts";
import {
  checkAppSecret,
  isBayOwned,
  loadEnvFile,
  parseAssignments,
  refuseBayOwned,
  writeEnvFile,
} from "./appEnv.ts";
import { appsRestartOn } from "./appsRestartOn.ts";
import {
  type AppRecord,
  AppStore,
  appKey,
  domainOf,
  isComposeMember,
  replicaCountOf,
} from "./AppStore.ts";
import {
  AppSupervisor,
  parseMemory,
  parsePids,
  poolState,
  RELAXABLE,
} from "./AppSupervisor.ts";
import { containerName, type LogLine } from "./DockerClient.ts";
import { RUNTIME_IMAGES, imageRef } from "./runtimeImages.ts";

export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;
export const KEEP_ARTIFACTS = 5;

export interface DeployInput {
  artifact: string;
  name?: string;
  env: string;
  domains?: string[];
  slice?: string;
  secrets?: Record<string, string>;
  appSecretCandidate?: string;
  /** The backup policy the app declares: the `app` layer. */
  backupPolicy?: Record<string, unknown>;
  /** How many replicas it runs from this deploy on; else the count it ran at. */
  replicas?: number;
}

/** A replica's line, merged by time: `[#2] ...` once the app runs more than one. */
export interface ReplicaLogLine extends LogLine {
  replica?: number;
}

/** Docker's RFC 3339 prefix (`timestamps=1`) split off a line. */
export const splitTimestamp = (text: string): { at: string; text: string } => {
  const space = text.indexOf(" ");
  if (space > 0 && /^\d{4}-\d{2}-\d{2}T/.test(text))
    return { at: text.slice(0, space), text: text.slice(space + 1) };
  return { at: "", text };
};

/**
 * What a `logs` command keeps of the tail (#Q5227): the lines matching
 * `grep`, and those of the last `sinceSeconds`. A line Docker gave no time
 * is kept by `sinceSeconds`.
 */
export interface LogFilter {
  /**
   * RE2 (`re2js`), as the Go Bay ran it: linear in the line, so a pattern
   * any project member sends cannot stall this process, its proxy included,
   * the way a backtracking `RegExp` can.
   */
  grep?: { test(text: string): boolean };
  sinceSeconds?: number;
}

/** A `logs` command's pattern, compiled as RE2, or why it does not compile. */
export const compileLogGrep = (
  pattern: string,
): { test(text: string): boolean } => {
  try {
    return RE2JS.compile(pattern);
  } catch (error) {
    throw new Error(
      `the grep pattern does not compile: ${(error as Error).message}`,
    );
  }
};

/** The filter as a predicate over a line's time and text. */
export const logPredicate = (
  filter: LogFilter,
  nowMs: number,
): ((at: string, text: string) => boolean) => {
  // 0, like absent, keeps every line.
  const since = filter.sinceSeconds
    ? nowMs - filter.sinceSeconds * 1000
    : undefined;
  return (at, text) => {
    if (filter.grep && !filter.grep.test(text)) return false;
    if (since !== undefined && at) {
      // Docker's nanoseconds, cut to what Date reads.
      const ms = Date.parse(at.replace(/(\.\d{3})\d+/, "$1"));
      if (!Number.isNaN(ms) && ms < since) return false;
    }
    return true;
  };
};

/** The longest line a `logs` answer carries, cut with `…`. */
export const MAX_LOG_LINE = 2000;

/** The largest `logs` answer: what Lore's result route reads (1 MiB). */
export const MAX_LOGS_ANSWER_BYTES = 1024 * 1024;

/**
 * A `logs` answer that fits (#Q5227): each line cut at {@link MAX_LOG_LINE}
 * characters, ending in `…`, and the OLDEST lines dropped until the answer
 * is at most `maxBytes` as JSON, counted in `truncated`: the newest are the
 * ones somebody is looking for.
 */
export const fitLogsAnswer = (
  lines: LogLine[],
  maxBytes = MAX_LOGS_ANSWER_BYTES,
): {
  status: "done";
  logs: Array<{ stream: LogLine["stream"]; text: string }>;
  truncated?: number;
} => {
  const logs = lines.map((l) => ({
    stream: l.stream,
    text:
      l.text.length > MAX_LOG_LINE
        ? `${l.text.slice(0, MAX_LOG_LINE - 1)}…`
        : l.text,
  }));
  const size = (it: unknown) =>
    new TextEncoder().encode(JSON.stringify(it)).length;
  // Room for the envelope and a `truncated` count.
  let budget = maxBytes - size({ status: "done", logs: [], truncated: 0 }) - 16;
  // From the newest back: `first` is the oldest line that still fits.
  let first = logs.length;
  while (first > 0) {
    const cost = size(logs[first - 1]) + 1;
    if (cost > budget) break;
    budget -= cost;
    first--;
  }
  const dropped = first;
  return {
    status: "done",
    logs: logs.slice(dropped),
    ...(dropped > 0 ? { truncated: dropped } : {}),
  };
};

/**
 * Each replica's lines merged in time order, prefixed `[#idx]` when more
 * than one replica speaks, the last `lines` of them, and of those only what
 * `keep` keeps.
 */
export const mergeReplicaLogs = (
  perReplica: Array<{ index: number; lines: LogLine[] }>,
  lines: number,
  keep: (at: string, text: string) => boolean = () => true,
): ReplicaLogLine[] => {
  const prefixed = perReplica.length > 1;
  const all = perReplica.flatMap(({ index, lines: list }) =>
    list.flatMap((line, order) => {
      const { at, text } = splitTimestamp(line.text);
      if (!keep(at, text)) return [];
      return {
        at,
        order,
        index,
        line: {
          stream: line.stream,
          text: prefixed ? `[#${index}] ${text}` : text,
          replica: index,
        },
      };
    }),
  );
  all.sort((a, b) =>
    a.at === b.at
      ? a.index === b.index
        ? a.order - b.order
        : a.index - b.index
      : a.at < b.at
        ? -1
        : 1,
  );
  return all.slice(-lines).map((x) => x.line);
};

export interface DeployOutcome {
  result: DeployResult;
  url?: string;
  warning?: string;
  image?: string;
  pruned: string[];
  /** The pre-deploy backup taken, when the policy asks for one. */
  preDeployBackup?: string;
  /** What a first deploy did with its empty database: restored, or why not. */
  database?: Record<string, unknown>;
}

/** A deploy that did not land, and what it left serving. */
export class DeployFailure extends Error {
  public readonly detail: {
    release?: string;
    rolledBackTo?: string;
    running?: boolean;
  };

  constructor(message: string, detail: DeployFailure["detail"] = {}) {
    super(message);
    this.detail = detail;
  }
}

/** `<project>-<app>`, or `<app>` with no project. */
export const instanceName = (payload: {
  app: string;
  project?: string;
  stack?: string;
  service?: string;
}): string =>
  payload.stack && payload.service
    ? `${payload.stack}.${payload.service}`
    : payload.app.includes(".")
      ? payload.app
      : payload.project
        ? `${payload.project}-${payload.app}`
        : payload.app;

/**
 * Bay's `apps` module: app instances deployed from `alepha pack`
 * artifacts, run as hardened containers, replaced blue/green, and rolled
 * back when a release fails its first two minutes. Linux only, like the
 * Go Bay's deploy role: on macOS the config refuses `apps:enabled`.
 */
export class Apps {
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly control = $inject(ControlServer);
  protected readonly link = $inject(MachineLink);
  protected readonly inventory = $inject(MachineInventory);
  protected readonly store = $inject(AppStore);
  protected readonly deployer = $inject(AppDeployer);
  protected readonly ledger = $inject(Ledger);
  public readonly supervisor = $inject(AppSupervisor);
  protected readonly backups = $inject(Backups);
  protected readonly hostChanges = $inject(HostChangeNotifier);
  protected readonly stacks = $inject(Stacks);
  protected readonly dateTime = $inject(DateTimeProvider);
  /** Every command and control call running: the stop waits for them. */
  protected readonly inFlight = new InFlight();
  protected root?: string;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.daemon.register({
        name: "apps",
        restartOn: appsRestartOn,
        start: async ({ paths }) => {
          this.inFlight.open();
          if (!this.config.current.apps.enabled) return;
          this.root = this.config.current.apps.dataDir ?? paths.dataDir;
          this.supervisor.use(this.root);
          await this.reconcile();
        },
        // A deploy outlives no stop (#Q5258): its record is written while the
        // state store still takes writes, which it closes after every module.
        // One that arrives once the stop began is refused: the link still
        // takes commands while the parts after this one stop.
        stop: async () => {
          this.supervisor.cancelAllWatches();
          this.inFlight.close();
          if (!(await this.inFlight.drain())) {
            this.log.warn(
              "An app operation was still running when Bay stopped: what it changes is not recorded",
              { running: this.inFlight.size },
            );
          }
        },
      });
      this.inventory.register("apps", () => this.inventoryPart());
      this.registerCommands();
      this.registerRoutes();
    },
  });

  protected get appsRoot(): string {
    if (!this.root || !this.config.current.apps.enabled) {
      throw new ControlRefusal(
        "apps is off on this Bay (bay set apps true, on Linux)",
        409,
      );
    }
    return this.root;
  }

  /**
   * On boot: every app that is not stopped runs. A container whose
   * definition is the one Bay would create now is left running; any other
   * is started again.
   */
  public async reconcile(): Promise<void> {
    for (const app of this.store.list()) {
      // Compose runs a stack's services; an app service waits for its first deploy.
      if (
        app.stopped ||
        app.static ||
        isComposeMember(app) ||
        (app.serviceKind === "app" && !app.release)
      )
        continue;
      const key = appKey(app.name, app.env);
      if (!app.replicas?.length) {
        try {
          this.log.info("Starting an app on boot", { app: key });
          await this.supervisor.start(app);
        } catch (error) {
          this.log.error("An app did not start on boot", { app: key, error });
        }
        continue;
      }
      // Replica by replica: one that is not the container Bay would create
      // now is started again alone, its siblings serving on.
      for (const replica of app.replicas) {
        try {
          const spec = await this.supervisor.containerSpec(app, replica.port, {
            index: replica.index,
            count: replicaCountOf(app),
          });
          const reason = await this.supervisor.docker.adoptable(
            replica.container,
            spec,
          );
          if (!reason) continue;
          this.log.info("Starting a replica on boot", {
            app: key,
            replica: replica.index,
            reason,
          });
          await this.supervisor.startReplica(app, replica);
        } catch (error) {
          this.log.error("A replica did not start on boot", {
            app: key,
            replica: replica.index,
            error,
          });
        }
      }
    }
  }

  protected claim(key: string, what: string): () => void {
    return this.supervisor.claim(key, what);
  }

  public app(key: string): AppRecord {
    const app = this.store.get(key);
    if (!app) throw new ControlRefusal(`no app ${key} on this Bay`, 404);
    return app;
  }

  /**
   * Deploy an artifact. A running app is replaced blue/green, and a release
   * that never becomes ready leaves the previous container serving; one that
   * was not running is started, and rolled back to its previous release if
   * it does not come up. Either way a new release is watched for two minutes.
   */
  public deploy(input: DeployInput): Promise<DeployOutcome> {
    // An upgrade waits for it (#Q5301).
    const what = input.name ? appKey(input.name, input.env) : "an app";
    return this.ledger.run(`deploy ${what}`, async () => {
      const outcome = await this.deployArtifact(input);
      this.hostChanges.notify(`app-deploy:${what}`);
      return outcome;
    });
  }

  protected async deployArtifact(input: DeployInput): Promise<DeployOutcome> {
    const root = this.appsRoot;
    // The name keys the lock, the pre-deploy backup and blue/green: a
    // deploy without one would skip all three on a running app.
    if (!input.name)
      throw new ControlRefusal(
        "a deploy needs the app's name (--name): it is what Bay locks, backs up and swaps blue/green",
      );
    const key = appKey(input.name, input.env);
    const release = this.claim(key, "deploy");
    try {
      const existing = this.store.get(key);
      const blueGreen = Boolean(
        existing &&
        !existing.static &&
        !existing.stopped &&
        (await this.supervisor.running(existing)),
      );
      const deployStart = this.dateTime.now().toDate();
      if (input.backupPolicy && existing)
        await this.backups.declare(key, input.backupPolicy).catch((error) => {
          throw new DeployFailure(
            `backup policy: ${(error as Error).message}`,
            {
              running: blueGreen,
            },
          );
        });
      const preDeployBackup = existing
        ? await this.backups.beforeDeploy(key).catch((error) => {
            throw new DeployFailure(
              `the pre-deploy backup failed, so nothing was deployed: ${(error as Error).message}`,
              { running: blueGreen },
            );
          })
        : undefined;
      const hold = blueGreen ? () => {} : this.supervisor.hold(key);
      let result: DeployResult;
      try {
        result = await this.deployer.run({
          root,
          artifact: input.artifact,
          name: input.name,
          env: input.env,
          domains: input.domains,
          baseDomain: this.config.current.apps.baseDomain,
          slice: input.slice,
          secrets: input.secrets,
          appSecretCandidate: input.appSecretCandidate,
          replicas: input.replicas,
        });
      } catch (error) {
        hold();
        throw new DeployFailure((error as Error).message, {
          running: blueGreen,
        });
      }
      let app = result.app;
      let database: Record<string, unknown> | undefined;
      try {
        const deployed = appKey(app.name, app.env);
        if (input.backupPolicy && !existing)
          await this.backups.declare(deployed, input.backupPolicy);
        if (result.databaseCreated) {
          database = await this.backups.autoRestore(
            deployed,
            deployStart,
            result.secretSource === SECRET_MINTED,
          );
          app = this.store.get(deployed) ?? app;
        }
        if (!app.static) await this.supervisor.prepareRuntime(app);
        if (blueGreen) await this.supervisor.replace(app);
        else await this.supervisor.start(app);
      } catch (error) {
        throw await (blueGreen
          ? this.restoreCandidate(result, error as Error, existing)
          : this.restoreUnstartable(result, error as Error));
      } finally {
        hold();
      }
      if (result.previous && result.previous !== result.release) {
        void this.supervisor.watchAndRollback(app, result.previous);
      }
      const pruned = this.deployer.pruneReleases(root, app, result.previous);
      const runtime = app.static ? undefined : this.supervisor.runtimeRef(app);
      const domain = domainOf(app);
      return {
        result,
        url: domain ? `https://${domain}/` : undefined,
        warning: runtime?.warning,
        image: runtime?.ref,
        pruned,
        preDeployBackup,
        database,
      };
    } finally {
      release();
    }
  }

  /**
   * Deploy an image app: register it, then start it, blue/green when it
   * serves. A failure puts the previous record back, so the instance names
   * what is actually running; a first deploy that fails is removed.
   */
  public deployImage(
    input: Omit<ImageDeployOptions, "root" | "baseDomain">,
  ): Promise<AppRecord> {
    return this.ledger.run(`deploy ${appKey(input.name, input.env)}`, () =>
      this.deployImageNow(input),
    );
  }

  protected async deployImageNow(
    input: Omit<ImageDeployOptions, "root" | "baseDomain">,
  ): Promise<AppRecord> {
    const root = this.appsRoot;
    const key = appKey(input.name, input.env);
    const release = this.claim(key, "deploy");
    try {
      const existing = this.store.get(key);
      const wasRunning = Boolean(
        existing &&
        !existing.stopped &&
        (await this.supervisor.running(existing)),
      );
      let result: ImageDeployResult;
      try {
        result = await this.deployer.runImage({
          ...input,
          root,
          baseDomain: this.config.current.apps.baseDomain,
        });
      } catch (error) {
        throw new DeployFailure((error as Error).message, {
          running: wasRunning,
        });
      }
      try {
        await this.supervisor.prepareRuntime(result.app);
        if (wasRunning) await this.supervisor.replace(result.app);
        else await this.supervisor.start(result.app);
      } catch (error) {
        if (result.previous) await this.store.upsert(result.previous);
        else await this.supervisor.remove(result.app).catch(() => {});
        throw new DeployFailure(
          `${key} did not become ready on ${input.image}: ${(error as Error).message}`,
          {
            running: wasRunning,
          },
        );
      }
      const deployed = this.app(key);
      this.hostChanges.notify(`app-deploy-image:${key}`);
      return deployed;
    } finally {
      release();
    }
  }

  /** The new container never became ready: the previous one kept serving; `current` goes back. */
  protected async restoreCandidate(
    result: DeployResult,
    cause: Error,
    before?: AppRecord,
  ): Promise<DeployFailure> {
    const key = appKey(result.app.name, result.app.env);
    const detail: DeployFailure["detail"] = {
      release: result.release,
      running: true,
    };
    // The pool that kept serving keeps its count: a refused `--replicas 8`
    // must not make the next restart or reboot start eight.
    await this.store
      .patch(key, (a) => {
        if (before?.replicaCount === undefined) delete a.replicaCount;
        else a.replicaCount = before.replicaCount;
      })
      .catch(() => {});
    if (result.previous && result.previous !== result.release) {
      try {
        swapRelease(this.supervisor.instance(result.app), result.previous);
        await this.store.patch(key, (a) => {
          a.release = result.previous!;
        });
        detail.rolledBackTo = result.previous;
      } catch (error) {
        this.log.error(
          "The candidate failed and current could not be put back",
          { app: key, error },
        );
      }
    }
    return new DeployFailure(
      `release ${result.release} did not become ready and was never switched to; ${key} kept serving: ${cause.message}`,
      detail,
    );
  }

  /** A release that will not boot, on an app that was not serving: back to the previous one. */
  protected async restoreUnstartable(
    result: DeployResult,
    cause: Error,
  ): Promise<DeployFailure> {
    const key = appKey(result.app.name, result.app.env);
    const detail: DeployFailure["detail"] = {
      release: result.release,
      running: false,
    };
    if (!result.previous || result.previous === result.release) {
      return new DeployFailure(
        `${key} is DOWN: release ${result.release} did not become ready and there is no earlier release to fall back to: ${cause.message}`,
        detail,
      );
    }
    try {
      await this.supervisor.rollbackTo(this.app(key), result.previous);
    } catch (error) {
      return new DeployFailure(
        `${key} is DOWN: release ${result.release} did not become ready AND the rollback to ${result.previous} failed: ${cause.message} (rollback: ${(error as Error).message})`,
        detail,
      );
    }
    detail.rolledBackTo = result.previous;
    detail.running = true;
    return new DeployFailure(
      `release ${result.release} did not become ready and was rolled back to ${result.previous}, which is serving again: ${cause.message}`,
      detail,
    );
  }

  public async start(key: string): Promise<void> {
    if (await this.composeVerb("start", key)) return;
    const release = this.claim(key, "start");
    try {
      await this.supervisor.prepareRuntime(this.app(key));
      await this.supervisor.start(this.app(key));
    } finally {
      release();
    }
  }

  public async stop(key: string): Promise<void> {
    if (await this.composeVerb("stop", key)) return;
    const release = this.claim(key, "stop");
    try {
      await this.supervisor.stop(this.app(key));
    } finally {
      release();
    }
  }

  /** Refuses an app nobody runs: `start` is the way back from `stop`. */
  public async restart(key: string): Promise<void> {
    if (await this.composeVerb("restart", key)) return;
    const release = this.claim(key, "restart");
    try {
      const app = this.app(key);
      if (app.stopped)
        throw new ControlRefusal(`${key} is stopped: start it instead`, 409);
      await this.supervisor.restart(app);
    } finally {
      release();
    }
  }

  /** Unregister and stop serving; its data, `.env` and releases stay. */
  public async remove(key: string): Promise<void> {
    const app = this.app(key);
    if (app.stack)
      throw new ControlRefusal(
        `${key} is a service of ${app.stack}/${app.env}: remove it from the compose file, or destroy the stack (bay stacks destroy ${app.stack}/${app.env})`,
        409,
      );
    const release = this.claim(key, "remove");
    try {
      await this.supervisor.remove(this.app(key));
    } finally {
      release();
    }
  }

  /** A verb on a service Compose runs goes through Compose. */
  protected async composeVerb(
    verb: "start" | "stop" | "restart",
    key: string,
  ): Promise<boolean> {
    const app = this.app(key);
    if (!isComposeMember(app)) return false;
    await this.stacks.service(verb, app.stack!, app.env, app.service!);
    return true;
  }

  /**
   * The tail of the app's output: every replica's, merged in time order and
   * prefixed `[#idx]` when it runs more than one, or the one `replica` names.
   */
  public async logs(
    key: string,
    lines = 200,
    replica: number | "all" = "all",
    filter: LogFilter = {},
  ): Promise<ReplicaLogLine[]> {
    const app = this.app(key);
    if (app.static) return [];
    const replicas = (app.replicas ?? []).filter(
      (r) => replica === "all" || r.index === replica,
    );
    if (replica !== "all" && !replicas.length)
      throw new ControlRefusal(
        `${key} has no replica #${replica} (it runs ${app.replicas?.length ?? 0})`,
        404,
      );
    const per = await Promise.all(
      replicas.map(async (r) => ({
        index: r.index,
        lines: await this.supervisor.docker.logs(r.container, lines, true),
      })),
    );
    const merged = mergeReplicaLogs(
      per,
      lines,
      logPredicate(filter, this.dateTime.nowMillis()),
    );
    // One replica named on a pool of several still says which it is.
    if (replica !== "all" && (app.replicas?.length ?? 0) > 1)
      for (const line of merged) line.text = `[#${replica}] ${line.text}`;
    return merged;
  }

  /** Run the app at `n` replicas; a service Compose runs is scaled by its compose file. */
  public async scale(key: string, n: number) {
    const app = this.app(key);
    if (isComposeMember(app))
      throw new ControlRefusal(
        `${key} is a service Compose runs: only an app service (x-lore.app) has replicas`,
        409,
      );
    const release = this.claim(key, "scale");
    try {
      return { key, ...(await this.supervisor.scale(app, n)) };
    } finally {
      release();
    }
  }

  /** The app's own variables; Bay-owned keys are shown by name only. */
  public env(key: string): { values: Record<string, string>; owned: string[] } {
    const env = loadEnvFile(
      join(this.supervisor.instance(this.app(key)), ".env"),
    );
    const values: Record<string, string> = {};
    const owned: string[] = [];
    for (const [k, v] of Object.entries(env)) {
      if (isBayOwned(k)) owned.push(k);
      else values[k] = v;
    }
    return { values, owned: owned.sort() };
  }

  /** Set or unset the app's own variables, then restart it when it runs. */
  public async setEnv(
    key: string,
    set: Record<string, string>,
    unset: string[] = [],
  ): Promise<string[]> {
    refuseBayOwned(set);
    refuseBayOwned(Object.fromEntries(unset.map((k) => [k, ""])));
    const app = this.app(key);
    if (app.static)
      throw new ControlRefusal(
        `${key} is a static site: it has no environment`,
        409,
      );
    const path = join(this.supervisor.instance(app), ".env");
    const env = loadEnvFile(path);
    const changed: string[] = [];
    for (const [k, v] of Object.entries(set)) {
      if (env[k] !== v) changed.push(k);
      env[k] = v;
    }
    for (const k of unset) {
      if (k in env) changed.push(k);
      delete env[k];
    }
    if (!changed.length) return [];
    writeEnvFile(path, env);
    this.hostChanges.notify(`app-env:${key}`);
    if (!app.stopped) await this.restart(key);
    return changed.sort();
  }

  /**
   * Replace the instance's APP_SECRET with a fresh key, or the one given:
   * every session it signed is signed out, every link it signed stops
   * verifying. The new key is escrowed with Lore at the next deploy.
   */
  public async replaceSecret(key: string, value?: string): Promise<void> {
    const app = this.app(key);
    if (app.static)
      throw new ControlRefusal(
        `${key} is a static site: it has no APP_SECRET`,
        409,
      );
    const next = value ?? randomBytes(32).toString("hex");
    checkAppSecret(next);
    const path = join(this.supervisor.instance(app), ".env");
    const env = loadEnvFile(path);
    env.APP_SECRET = next;
    writeEnvFile(path, env);
    this.hostChanges.notify(`app-secret:${key}`);
    await this.store.patch(key, (a) => {
      a.secretSource = value ? "operator" : "minted";
    });
    if (!app.stopped) await this.restart(key);
  }

  /** Memory, pids, and which hardening is relaxed; applied by a restart. */
  public async harden(
    key: string,
    options: {
      memory?: string;
      pids?: string;
      relax?: string[];
      enforce?: string[];
    },
  ): Promise<AppRecord> {
    if (
      this.app(key).runtime === "image" &&
      (options.relax?.length || options.enforce?.length)
    ) {
      throw new ControlRefusal(
        `${key} is an image app: it runs with its image's own user and capabilities already`,
      );
    }
    for (const what of [...(options.relax ?? []), ...(options.enforce ?? [])]) {
      if (!RELAXABLE.includes(what))
        throw new ControlRefusal(
          `"${what}" is not something Bay relaxes: ${RELAXABLE.join(", ")}`,
        );
    }
    const memory =
      options.memory === undefined ? undefined : parseMemory(options.memory);
    const pids =
      options.pids === undefined ? undefined : parsePids(options.pids);
    const app = await this.store.patch(key, (a) => {
      if (options.memory !== undefined) a.memoryBytes = memory;
      if (options.pids !== undefined) a.pidsLimit = pids;
      const relaxed = new Set(a.relaxed ?? []);
      for (const r of options.relax ?? []) relaxed.add(r);
      for (const r of options.enforce ?? []) relaxed.delete(r);
      a.relaxed = [...relaxed].sort();
    });
    if (!app.stopped && !app.static) await this.restart(key);
    return app;
  }

  /** Each runtime image, its pinned ref, and the lock `pull` recorded. */
  public runtimes() {
    const locks = (this.state.current.runtimes?.locks ?? {}) as Record<
      string,
      string
    >;
    return RUNTIME_IMAGES.map((image) => ({
      runtime: image.runtime,
      major: image.major,
      tag: image.tag,
      ref: locks[image.tag] || imageRef(image),
      locked: Boolean(locks[image.tag]),
    }));
  }

  /** Resolve each runtime tag to its newest digest, and record it: a patched base image reaches the apps at their next restart. */
  public async pullRuntimes(): Promise<Array<{ tag: string; ref: string }>> {
    const pulled: Array<{ tag: string; ref: string }> = [];
    for (const image of RUNTIME_IMAGES) {
      const ref = await this.supervisor.docker.resolveDigest(image.tag);
      pulled.push({ tag: image.tag, ref });
    }
    await this.state.update((state) => {
      state.runtimes.locks = Object.fromEntries(
        pulled.map((p) => [p.tag, p.ref]),
      );
    });
    return pulled;
  }

  public async status(key?: string) {
    const apps = key ? [this.app(key)] : this.store.list();
    return Promise.all(
      apps.map(async (app) => {
        const k = appKey(app.name, app.env);
        // A service Compose runs has no replicas: its one container is it.
        const compose = isComposeMember(app);
        const replicas =
          app.static || compose
            ? []
            : await this.supervisor.replicaStates(app).catch(() => []);
        const state = app.static
          ? app.stopped
            ? "stopped"
            : "serving"
          : app.stopped
            ? "stopped"
            : compose
              ? await this.supervisor.docker
                  .state(containerName(k))
                  .catch(() => "unknown")
              : poolState(replicas.map((r) => r.state));
        return {
          key: k,
          name: app.name,
          env: app.env,
          stack: app.stack,
          service: app.service,
          serviceKind: app.serviceKind,
          stackApp: app.stackApp,
          stackReplicas: app.stackReplicas,
          domains: app.domains,
          release: app.release,
          runtime: app.runtime,
          image: app.image,
          state,
          port: app.hostPort ?? app.port,
          replicaCount: app.static || compose ? undefined : replicaCountOf(app),
          replicas: replicas.map((r) => ({
            index: r.index,
            port: r.port,
            state: r.state,
            // Serving: running, and not out of the proxy's pool.
            healthy:
              r.state === "running" && !this.supervisor.ejected.has(r.port),
            restarts: r.restarts,
          })),
          memoryBytes: app.memoryBytes,
          pidsLimit: app.pidsLimit,
          relaxed: app.relaxed ?? [],
          deployedAt: app.deployedAt,
          lastRequestAt: app.lastRequestAt,
        };
      }),
    );
  }

  protected async inventoryPart(): Promise<
    Record<string, unknown> | undefined
  > {
    if (!this.config.current.apps.enabled || !this.root) return undefined;
    const now = this.dateTime.now().toDate();
    const list = await this.status().catch(() => []);
    // Each app's backups in the host shape (#Q5104), so Lore reads a
    // machine copy's Backups tab and freshness tile like a Bay host's.
    return {
      list: list.map((row) => {
        const app = this.store.get(row.key);
        return app
          ? { ...row, ...this.backups.inventoryFields(app, now) }
          : row;
      }),
    };
  }

  // ---------------------------------------------------------------- the link

  /**
   * The artifact a deploy names, held under `<root>/artifacts/<sha256>`:
   * downloaded once, checked against the digest the command names and the
   * one Lore sends, and kept for the next deploy of the same build.
   */
  public async pullArtifact(
    id: string,
    sha256: string,
    context: CommandContext,
  ): Promise<string> {
    const dir = join(this.appsRoot, "artifacts");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dest = join(dir, `${sha256}.tar`);
    if (existsSync(dest)) return dest;
    context.ack("running", { step: "downloading" });
    const response = await context.api.machineArtifact.fetch({
      params: { id },
    });
    const announced = response.headers.get("x-artifact-sha256")?.toLowerCase();
    if (announced && announced !== sha256) {
      throw new Error(
        `Lore serves an artifact of digest ${announced}, not the ${sha256} the command names`,
      );
    }
    const file = response.data as { stream: () => ReadableStream<Uint8Array> };
    const tmp = `${dest}.${process.pid}.part`;
    const hash = createHash("sha256");
    let size = 0;
    try {
      await pipeline(
        Readable.fromWeb(file.stream() as any),
        async function* (source) {
          for await (const chunk of source as AsyncIterable<Buffer>) {
            size += chunk.length;
            if (size > MAX_ARTIFACT_BYTES)
              throw new Error("the artifact is over 2 GiB");
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(tmp, { mode: 0o600 }),
      );
      context.ack("running", { step: "verifying" });
      const got = hash.digest("hex");
      if (got !== sha256)
        throw new Error(
          `the artifact downloaded has digest ${got}, not ${sha256}`,
        );
      renameSync(tmp, dest);
    } finally {
      rmSync(tmp, { force: true });
    }
    return dest;
  }

  /** Keep the newest artifacts only. */
  protected pruneArtifacts(): void {
    const dir = join(this.appsRoot, "artifacts");
    if (!existsSync(dir)) return;
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".tar"))
      .map((f) => ({ f, at: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const { f } of files.slice(KEEP_ARTIFACTS))
      rmSync(join(dir, f), { force: true });
  }

  /** Upload what an app command did, then ack it. */
  public async finish(
    id: string,
    context: CommandContext,
    outcome: MachineAppOutcome,
  ): Promise<void> {
    try {
      await context.api.machineResult({
        params: { id },
        body: {
          file: new File([JSON.stringify(outcome)], "outcome.json", {
            type: "application/json",
          }),
        },
      });
    } catch (error) {
      this.log.warn("Could not upload an app command's outcome", {
        command: id,
        error,
      });
    }
    context.ack(
      outcome.status,
      outcome.reason ? { reason: outcome.reason } : undefined,
    );
  }

  protected async deployCommand(
    id: string,
    payload: unknown,
    context: CommandContext,
  ): Promise<void> {
    const cmd = machineAppDeployPayloadSchema.parse(payload);
    const name = instanceName(cmd);
    const key = appKey(name, cmd.environment);
    const artifact = await this.pullArtifact(id, cmd.artifact.sha256, context);
    context.ack("running", { step: "deploying" });
    const secrets = await context.api.machineSecrets({ params: { id } });
    // The key Lore holds for this copy: asked by value only when the instance has none.
    const instance = instanceDir(this.appsRoot, name, cmd.environment);
    const current = loadEnvFile(join(instance, ".env")).APP_SECRET;
    const lore = await context.api.machineAppSecret({
      params: { id },
      query: current ? {} : { value: "1" },
    });
    const outcome = await this.deploy({
      artifact,
      name,
      env: cmd.environment,
      domains: cmd.domains,
      slice: cmd.runtime,
      secrets: Object.fromEntries(
        Object.entries(secrets).filter(([k]) => !isBayOwned(k)),
      ),
      appSecretCandidate: current ? undefined : lore.value,
      backupPolicy: cmd.backupPolicy,
      replicas: cmd.replicas,
    });
    // Escrow: Lore holds the key the instance runs on.
    const running = loadEnvFile(join(instance, ".env")).APP_SECRET;
    if (running && !outcome.result.app.static) {
      const sha = createHash("sha256").update(running).digest("hex");
      if (sha !== lore.sha256) {
        await context.api
          .machinePushAppSecret({ params: { id }, body: { value: running } })
          .catch((error) =>
            this.log.warn("Could not escrow the APP_SECRET with Lore", {
              app: key,
              error,
            }),
          );
      }
    }
    this.pruneArtifacts();
    await this.finish(id, context, {
      status: "done",
      release: outcome.result.release,
      previous: outcome.result.previous,
      url: outcome.url,
      warning:
        [outcome.warning, outcome.database?.warning]
          .filter(Boolean)
          .join("; ") || undefined,
      appSecretSource: outcome.result.secretSource,
      image: outcome.image,
      running: true,
    });
  }

  protected registerCommands(): void {
    const handle = (
      kind: string,
      run: (
        id: string,
        payload: unknown,
        context: CommandContext,
      ) => Promise<void>,
    ) => {
      const runCommand = async (
        command: { id: string; payload: unknown },
        context: CommandContext,
      ): Promise<void> => {
        try {
          this.inFlight.refuseIfClosed();
          if (!this.config.current.apps.enabled)
            throw new Error(
              "this machine does not run apps (apps:enabled is off)",
            );
          await run(command.id, command.payload, context);
        } catch (error) {
          const detail = error instanceof DeployFailure ? error.detail : {};
          await this.finish(command.id, context, {
            status: "failed",
            reason: (error as Error).message.slice(0, 2000),
            ...detail,
          });
        }
      };
      this.link.handle(kind, (command, context) =>
        this.inFlight.run(() => runCommand(command, context)),
      );
    };
    const keyOf = (payload: unknown) => {
      const cmd = machineAppPayloadSchema.parse(payload);
      return appKey(instanceName(cmd), cmd.environment);
    };
    handle("deploy", (id, payload, context) =>
      this.deployCommand(id, payload, context),
    );
    for (const kind of ["start", "stop", "restart", "remove"] as const) {
      handle(kind, async (id, payload, context) => {
        await this[kind](keyOf(payload));
        await this.finish(id, context, { status: "done" });
      });
    }
    handle("scale", async (id, payload, context) => {
      const cmd = machineAppScalePayloadSchema.parse(payload);
      const { from, to } = await this.scale(
        appKey(instanceName(cmd), cmd.environment),
        cmd.replicas,
      );
      await this.finish(id, context, { status: "done", scale: { from, to } });
    });
    handle("logs", async (id, payload, context) => {
      const cmd = machineAppLogsPayloadSchema.parse(payload);
      const grep = cmd.logs?.grep ? compileLogGrep(cmd.logs.grep) : undefined;
      const lines = await this.logs(
        appKey(instanceName(cmd), cmd.environment),
        cmd.lines ?? cmd.logs?.lines ?? 200,
        cmd.logs?.replica ?? "all",
        { grep, sinceSeconds: cmd.logs?.sinceSeconds },
      );
      await this.finish(id, context, fitLogsAnswer(lines));
    });
  }

  // ------------------------------------------------------- the control socket

  protected registerRoutes(): void {
    const keyOf = (body: unknown): string => {
      const key = (body as { key?: unknown })?.key;
      if (typeof key !== "string" || !key.includes("/"))
        throw new ControlRefusal("an app is named <name>/<env>");
      return key;
    };
    const refusing = <T>(run: () => Promise<T>): Promise<T> =>
      this.inFlight.run(async () => {
        try {
          this.inFlight.refuseIfClosed();
          return await run();
        } catch (error) {
          if (error instanceof ControlRefusal) throw error;
          throw new ControlRefusal((error as Error).message);
        }
      });
    this.control.route("GET", "/v1/apps", () =>
      refusing(async () => ({ apps: await this.status() })),
    );
    this.control.route("POST", "/v1/apps/status", ({ body }) =>
      refusing(async () => ({ apps: await this.status(keyOf(body)) })),
    );
    this.control.route("POST", "/v1/apps/deploy", ({ body }) =>
      refusing(async () => {
        const input = body as Partial<DeployInput> & {
          secretsText?: string;
          image?: string;
          port?: number;
          healthPath?: string;
        };
        const secrets = input.secretsText
          ? parseAssignments(input.secretsText)
          : undefined;
        if (typeof input.image === "string") {
          if (typeof input.name !== "string" || typeof input.env !== "string") {
            throw new ControlRefusal("an image deploy takes a name and an env");
          }
          try {
            const app = await this.deployImage({
              name: input.name,
              env: input.env,
              domains: input.domains,
              image: input.image,
              containerPort: Number(input.port),
              healthPath: input.healthPath,
              secrets,
              replicas: input.replicas,
            });
            return {
              key: appKey(app.name, app.env),
              release: app.release,
              url: domainOf(app) ? `https://${domainOf(app)}/` : undefined,
              image: app.image,
              healthCheck: app.healthCheck,
            };
          } catch (error) {
            if (error instanceof DeployFailure)
              throw new ControlRefusal(error.message, 502);
            throw error;
          }
        }
        if (
          typeof input.artifact !== "string" ||
          typeof input.env !== "string"
        ) {
          throw new ControlRefusal("deploy takes an artifact path and an env");
        }
        try {
          const outcome = await this.deploy({
            artifact: input.artifact,
            name: input.name,
            env: input.env,
            domains: input.domains,
            slice: input.slice,
            secrets,
            backupPolicy: input.backupPolicy,
            replicas: input.replicas,
          });
          return {
            key: appKey(outcome.result.app.name, outcome.result.app.env),
            replicas: replicaCountOf(outcome.result.app),
            release: outcome.result.release,
            previous: outcome.result.previous,
            url: outcome.url,
            image: outcome.image,
            warning: outcome.warning,
            secretSource: outcome.result.secretSource,
            pruned: outcome.pruned,
            preDeployBackup: outcome.preDeployBackup,
            database: outcome.database,
          };
        } catch (error) {
          if (error instanceof DeployFailure) {
            throw new ControlRefusal(
              `${error.message}${error.detail.rolledBackTo ? ` (now on ${error.detail.rolledBackTo})` : ""}`,
              502,
            );
          }
          throw error;
        }
      }),
    );
    for (const verb of ["start", "stop", "restart", "remove"] as const) {
      this.control.route("POST", `/v1/apps/${verb}`, ({ body }) =>
        refusing(async () => {
          await this[verb](keyOf(body));
          return { ok: true };
        }),
      );
    }
    this.control.route("POST", "/v1/apps/logs", ({ body }) =>
      refusing(async () => {
        const replica = (body as { replica?: unknown })?.replica;
        return {
          lines: await this.logs(
            keyOf(body),
            Number((body as any)?.lines) || 200,
            replica === undefined || replica === "all"
              ? "all"
              : Number(replica),
          ),
        };
      }),
    );
    this.control.route("POST", "/v1/apps/scale", ({ body }) =>
      refusing(async () =>
        this.scale(
          keyOf(body),
          Number((body as { replicas?: unknown }).replicas),
        ),
      ),
    );
    this.control.route("POST", "/v1/apps/env", ({ body }) =>
      refusing(async () => this.env(keyOf(body))),
    );
    this.control.route("POST", "/v1/apps/env/set", ({ body }) =>
      refusing(async () => {
        const b = body as { set?: Record<string, string>; unset?: string[] };
        return {
          changed: await this.setEnv(keyOf(body), b.set ?? {}, b.unset ?? []),
        };
      }),
    );
    this.control.route("POST", "/v1/apps/secret/replace", ({ body }) =>
      refusing(async () => {
        await this.replaceSecret(
          keyOf(body),
          (body as { value?: string }).value,
        );
        return { ok: true };
      }),
    );
    this.control.route("POST", "/v1/apps/harden", ({ body }) =>
      refusing(async () => {
        const app = await this.harden(
          keyOf(body),
          body as Parameters<Apps["harden"]>[1],
        );
        return {
          memoryBytes: app.memoryBytes,
          pidsLimit: app.pidsLimit,
          relaxed: app.relaxed ?? [],
        };
      }),
    );
    this.control.route("GET", "/v1/runtimes", () => ({
      runtimes: this.runtimes(),
    }));
    this.control.route("POST", "/v1/runtimes/pull", () =>
      refusing(async () => ({ pulled: await this.pullRuntimes() })),
    );
  }
}
