import {
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { availableParallelism, freemem, platform } from "node:os";
import { join } from "node:path";

import { $inject, AlephaError } from "alepha";

import { StateStore } from "../config/StateStore.ts";
import { ControlRefusal } from "../errors/BayErrors.ts";
import { loadEnvFile, stackBringsDatabase } from "../helpers/appEnv.ts";
import { selectRuntime } from "../helpers/runtimeImages.ts";
import { AppDeployer } from "./AppDeployer.ts";
import { type AppRecord, AppStore, type ReplicaSlot } from "./AppStore.ts";
import type { ContainerSpec } from "./DockerClient.ts";

/**
 * Builds hardened Docker {@link ContainerSpec} definitions for apps and
 * stack app services, validates replica/memory/pids limits, and resolves
 * runtime images and app UIDs.
 */
export class ContainerSpecBuilder {
  public static readonly RELEASE_MOUNT = "/app";
  public static readonly STOP_GRACE_SECONDS = 30;
  public static readonly DEFAULT_MEMORY = 512 * 1024 * 1024;
  public static readonly DEFAULT_PIDS = 256;
  public static readonly RELAX_WRITABLE_ROOTFS = "writable-rootfs";
  public static readonly RELAX_CAPABILITIES = "capabilities";
  public static readonly RELAXABLE = [
    ContainerSpecBuilder.RELAX_WRITABLE_ROOTFS,
    ContainerSpecBuilder.RELAX_CAPABILITIES,
  ];

  protected readonly store = $inject(AppStore);
  protected readonly state = $inject(StateStore);

  /** Overridden by specs. */
  public availableMemory: () => number | undefined = () =>
    ContainerSpecBuilder.availableMemory();

  public static availableMemory(): number | undefined {
    if (platform() !== "linux") return undefined;
    try {
      const line = readFileSync("/proc/meminfo", "utf8")
        .split("\n")
        .find((l) => l.startsWith("MemAvailable:"));
      const kib = Number(line?.split(/\s+/)[1]);
      return Number.isFinite(kib) ? kib * 1024 : freemem();
    } catch {
      return freemem();
    }
  }

  public static memoryRefusal(
    key: string,
    starting: number,
    ceiling: number,
    available: number | undefined,
  ): string | undefined {
    if (available === undefined) return undefined;
    const needed = starting * ceiling;
    if (needed <= available) return undefined;
    const mib = (n: number) => `${Math.round(n / 1024 / 1024)} MiB`;
    return `${key}: starting ${starting} replica(s) at ${mib(ceiling)} each needs ${mib(needed)}, and this machine has ${mib(available)} available: lower the count (bay apps scale), the memory ceiling (bay apps harden --memory), or free memory`;
  }

  public static otherSlot(slot?: ReplicaSlot): ReplicaSlot {
    return slot === "blue" ? "green" : "blue";
  }

  public static poolState(states: string[]): string {
    if (!states.length) return "absent";
    if (states.every((s) => s === states[0])) return states[0]!;
    return states.includes("running") ? "degraded" : states[0]!;
  }

  public static nanoCpusFor(cores: number): number {
    return Math.max(100, cores * 50) * 1e7;
  }

  public static parseMemory(raw: string): number | undefined {
    const text = raw.trim().toLowerCase();
    if (!text || text === "default") return undefined;
    const unit = { k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[text.at(-1)!];
    const n = Number(text.slice(0, -1));
    if (!unit || !Number.isFinite(n) || n <= 0)
      throw new AlephaError(
        `memory "${raw}": give a size like 768m or 2g, or default`,
      );
    const bytes = Math.round(n * unit);
    if (bytes < 64 * 1024 ** 2 || bytes > 64 * 1024 ** 3)
      throw new AlephaError(`memory "${raw}" is outside 64m..64g`);
    return bytes;
  }

  public static parsePids(raw: string): number | undefined {
    const text = raw.trim().toLowerCase();
    if (!text || text === "default") return undefined;
    const n = Number(text);
    if (!Number.isInteger(n) || n < 64 || n > 32768)
      throw new AlephaError(
        `pids "${raw}": give a count from 64 to 32768, or default`,
      );
    return n;
  }

  public static stackAppEnv(
    stackVars: Record<string, string>,
    appEnv: Record<string, string>,
  ): Record<string, string> {
    const out = { ...stackVars };
    for (const [k, v] of Object.entries(appEnv)) {
      if (
        k === "DATABASE_URL" &&
        v.startsWith("sqlite://") &&
        stackVars[k] &&
        !stackVars[k]!.startsWith("sqlite://")
      )
        continue;
      out[k] = v;
    }
    return out;
  }

  public static async checkHealth(
    port: number,
    path = "/health",
    timeoutMs = 2000,
  ): Promise<string | undefined> {
    try {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "manual",
      });
      const text = await response.text().catch(() => "");
      if (response.status >= 500) return `${path} answered ${response.status}`;
      if (response.status === 404) return undefined;
      try {
        const body = JSON.parse(text) as { ready?: unknown };
        if (body && typeof body === "object" && body.ready === false)
          return "the app reports ready=false";
      } catch {}
      return undefined;
    } catch (error) {
      const cause = (error as Error & { code?: string }).code;
      return `nothing answered on 127.0.0.1:${port}${cause ? ` (${cause})` : `: ${(error as Error).message}`}`;
    }
  }

  public static async waitHealthy(
    port: number,
    path: string | undefined,
    timeoutMs: number,
    now: () => number = () => performance.now(),
  ): Promise<void> {
    const deadline = now() + timeoutMs;
    for (;;) {
      const problem = await ContainerSpecBuilder.checkHealth(
        port,
        path,
        Math.min(2000, Math.max(250, deadline - now())),
      );
      if (!problem) return;
      if (now() >= deadline)
        throw new AlephaError(
          `not ready within ${timeoutMs / 1000}s: ${problem}`,
        );
      await Bun.sleep(200);
    }
  }

  public runtimeRef(app: AppRecord): { ref: string; warning?: string } {
    if (app.runtime === "image") return { ref: app.image! };
    if (app.runtimeImage) return { ref: app.runtimeImage };
    const locks = (this.state.current.runtimes?.locks ?? {}) as Record<
      string,
      string
    >;
    const selection = selectRuntime(app.runtime, app.runtimeVersion, locks);
    return { ref: selection.ref, warning: selection.warning };
  }

  public managesDatabase(root: string, app: AppRecord): boolean {
    if (!app.databasePath) return false;
    if (!app.stack) return true;
    return !stackBringsDatabase(
      root,
      AppStore.stackProject(app.stack, app.env),
    );
  }

  public checkReplicas(root: string, app: AppRecord, n: number): void {
    try {
      AppStore.checkReplicaCount(n);
    } catch (error) {
      throw new ControlRefusal((error as Error).message);
    }
    if (n > 1 && this.managesDatabase(root, app))
      throw new ControlRefusal(
        { status: 409 },
        {
          message: AppStore.sqliteRefusal(
            AppStore.appKey(app.name, app.env),
            n,
          ),
        },
      );
  }

  public checkMemory(
    app: AppRecord,
    starting: number,
    available = this.availableMemory(),
  ): void {
    const refusal = ContainerSpecBuilder.memoryRefusal(
      AppStore.appKey(app.name, app.env),
      starting,
      app.memoryBytes || ContainerSpecBuilder.DEFAULT_MEMORY,
      available,
    );
    if (refusal)
      throw new ControlRefusal({ status: 507 }, { message: refusal });
  }

  protected async user(app: AppRecord, writable: string[]): Promise<string> {
    if (process.getuid?.() !== 0)
      return `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
    const uid = await this.store.ensureUid(AppStore.appKey(app.name, app.env));
    for (const dir of writable) {
      mkdirSync(dir, { recursive: true, mode: 0o755 });
      const walk = (path: string) => {
        chownSync(path, uid, uid);
        if (lstatSync(path).isDirectory())
          for (const entry of readdirSync(path)) walk(join(path, entry));
      };
      walk(dir);
    }
    return `${uid}:${uid}`;
  }

  public async build(
    root: string,
    app: AppRecord,
    hostPort?: number,
    replica: { index: number; count: number } = {
      index: 1,
      count: AppStore.replicaCountOf(app),
    },
  ): Promise<ContainerSpec> {
    const spec = await this.memberSpec(root, app, hostPort);
    return {
      ...spec,
      env: {
        ...spec.env,
        BAY_REPLICA_INDEX: String(replica.index),
        BAY_REPLICAS: String(replica.count),
      },
    };
  }

  protected async memberSpec(
    root: string,
    app: AppRecord,
    hostPort?: number,
  ): Promise<ContainerSpec> {
    const spec = await this.ownSpec(root, app, hostPort);
    if (!app.stack || !app.service) return spec;
    const project = AppStore.stackProject(app.stack, app.env);
    const vars = loadEnvFile(join(root, "stacks", project, ".env"));
    return {
      ...spec,
      env: ContainerSpecBuilder.stackAppEnv(vars, spec.env),
      network: `${project}_default`,
      networkAliases: [app.service],
    };
  }

  protected async ownSpec(
    root: string,
    app: AppRecord,
    hostPort?: number,
  ): Promise<ContainerSpec> {
    const instance = AppDeployer.instanceDir(root, app.name, app.env);
    if (app.runtime === "image") {
      return {
        key: AppStore.appKey(app.name, app.env),
        image: app.image!,
        env: loadEnvFile(join(instance, ".env")),
        mounts: (app.volumes ?? []).map((v) => ({
          type: "volume" as const,
          source: v.name,
          target: v.target,
          readOnly: v.readOnly,
        })),
        port: app.containerPort,
        hostPort: hostPort ?? AppStore.upstreamPort(app),
        memoryBytes: app.memoryBytes || ContainerSpecBuilder.DEFAULT_MEMORY,
        pidsLimit: app.pidsLimit || ContainerSpecBuilder.DEFAULT_PIDS,
        nanoCpus: ContainerSpecBuilder.nanoCpusFor(availableParallelism()),
        stopGraceSeconds: ContainerSpecBuilder.STOP_GRACE_SECONDS,
      };
    }
    const release = realpathSync(join(instance, "current"));
    const writable = ["data", "storage", "scratch"].map((d) =>
      join(instance, d),
    );
    const env = loadEnvFile(join(instance, ".env"));
    env.SERVER_HOST = "0.0.0.0";
    const { ref } = this.runtimeRef(app);
    const relaxed = new Set(app.relaxed ?? []);
    return {
      key: AppStore.appKey(app.name, app.env),
      image: ref,
      cmd: [app.runtime, app.entry!],
      env,
      workDir: ContainerSpecBuilder.RELEASE_MOUNT,
      mounts: [
        {
          source: release,
          target: ContainerSpecBuilder.RELEASE_MOUNT,
          readOnly: true,
        },
        ...writable
          .filter((d) => existsSync(d))
          .map((d) => ({ source: d, target: d })),
      ],
      port: app.port,
      hostPort: hostPort ?? AppStore.upstreamPort(app),
      memoryBytes: app.memoryBytes || ContainerSpecBuilder.DEFAULT_MEMORY,
      pidsLimit: app.pidsLimit || ContainerSpecBuilder.DEFAULT_PIDS,
      nanoCpus: ContainerSpecBuilder.nanoCpusFor(availableParallelism()),
      user: await this.user(app, writable),
      readOnlyRootfs: !relaxed.has(ContainerSpecBuilder.RELAX_WRITABLE_ROOTFS),
      dropCapabilities: !relaxed.has(ContainerSpecBuilder.RELAX_CAPABILITIES),
      stopGraceSeconds: ContainerSpecBuilder.STOP_GRACE_SECONDS,
    };
  }
}
