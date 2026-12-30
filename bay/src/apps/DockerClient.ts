import { createHash } from "node:crypto";

import { Alepha, AlephaError } from "alepha";
import { HttpClient } from "alepha/server";

import { DockerError } from "../errors/BayErrors.ts";

export { DockerError };

export interface Mount {
  type?: "bind" | "volume";
  source: string;
  target: string;
  readOnly?: boolean;
}

/** What a container runs and how it is fenced. */
export interface ContainerSpec {
  key: string;
  image: string;
  cmd?: string[];
  env: Record<string, string>;
  workDir?: string;
  mounts: Mount[];
  /** The app's port inside the container. */
  port?: number;
  /** Where it is published on the host's loopback. */
  hostPort?: number;
  /**
   * Multiple container ports published on the host's loopback (#Q5505).
   * When `hostPort` is `0` or omitted, Docker binds an ephemeral host port
   * on `127.0.0.1` (`HostPort: "0"`).
   */
  ports?: Array<{ containerPort: number; hostPort?: number }>;
  memoryBytes?: number;
  pidsLimit?: number;
  nanoCpus?: number;
  user?: string;
  readOnlyRootfs?: boolean;
  dropCapabilities?: boolean;
  stopGraceSeconds?: number;
  noRestart?: boolean;
  registryAuth?: string;
  /** A user-defined network to join, instead of the default bridge. */
  network?: string;
  /** A fixed IPv4 address on `network`. */
  ipv4Address?: string;
  /** Names it answers to on `network`: a stack's app service by its service name. */
  networkAliases?: string[];
  /** Resolvers, pinned. */
  dns?: string[];
  /** The host's own network stack (`NetworkMode: host`): the ingress's Caddy. */
  hostNetwork?: boolean;
  /**
   * Isolate the container with `--network none` (`HostConfig.NetworkMode =
   * "none"` and no `NetworkingConfig`), for throwaway restore tests (#Q5436).
   */
  noNetwork?: boolean;
  /** Extra labels attached alongside `DOCKER_KEY_LABEL`. */
  extraLabels?: Record<string, string>;
  /** Capabilities given back after `dropCapabilities` (`NET_BIND_SERVICE`). */
  addCapabilities?: string[];
}

/** A user-defined bridge network, as Bay creates it. */
export interface NetworkSpec {
  name: string;
  /** The Linux bridge's name, matched by nftables. */
  bridge: string;
  subnet: string;
  gateway: string;
}

/** What a running container measures: every field absent when unknown. */
export interface ContainerGauges {
  /** RFC 3339, as Docker writes it. */
  startedAt?: string;
  restarts?: number;
  memoryBytes?: number;
}

export interface LogLine {
  stream: "stdout" | "stderr";
  text: string;
}

/**
 * Docker over its unix socket. Containers outlive Bay on purpose: an
 * upgrade or a crash of Bay never takes an app down.
 */
export class DockerClient {
  /**
   * The slice of the Docker Engine API Bay speaks: plain HTTP over the
   * daemon's unix socket, the API version pinned in the path so a daemon
   * upgrade cannot change a response shape under Bay.
   */
  public static readonly DOCKER_API_VERSION = "1.44";
  public static readonly DEFAULT_DOCKER_SOCKET = "/var/run/docker.sock";
  public static readonly DOCKER_KEY_LABEL = "dev.alepha.bay.key";
  public static readonly DOCKER_SPEC_LABEL = "dev.alepha.bay.spec";
  public static readonly RESTORE_TEST_LABEL = "dev.alepha.bay.restore-test";
  public static readonly CI_JOB_LABEL = "dev.alepha.bay.ci-job";

  protected static readonly CALL_TIMEOUT = 30_000;
  /** Figures are worth a short wait only: the report goes without them. */
  protected static readonly GAUGES_TIMEOUT = 3_000;
  protected static readonly START_TIMEOUT = 120_000;
  protected static readonly PULL_TIMEOUT = 15 * 60_000;
  protected static readonly STOP_MARGIN = 15_000;

  /** Three files of 10 MB: Docker's default keeps everything, and fills the disk. */
  public static readonly LOG_CONFIG = {
    Type: "json-file",
    Config: { "max-file": "3", "max-size": "10m" },
  };

  /**
   * The socket from DOCKER_HOST when it names a unix socket, the default
   * otherwise. A tcp:// DOCKER_HOST is refused: the Engine API is
   * root-equivalent, and Bay only speaks it over a socket whose file mode is
   * the authorization.
   */
  public static dockerSocket(host = process.env.DOCKER_HOST): string {
    if (!host) return DockerClient.DEFAULT_DOCKER_SOCKET;
    if (host.startsWith("unix://")) return host.slice("unix://".length);
    throw new AlephaError(
      `DOCKER_HOST=${host}: Bay only talks to Docker over a unix socket`,
    );
  }

  /** `bay-<name>-<env>`: one name per instance. */
  public static containerName(key: string): string {
    return `bay-${key.replaceAll("/", "-")}`;
  }

  public static candidateName(key: string): string {
    return `${DockerClient.containerName(key)}-next`;
  }

  /** JSON with every object's keys sorted, so a definition always hashes the same. */
  protected static stable(value: unknown): string {
    return JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          )
        : v,
    );
  }

  /**
   * The container definition. RestartPolicy `always` makes Docker the
   * supervisor (a crash and a reboot both bring it back); Init makes the
   * runtime not PID 1, so SIGTERM stops it. Hardened by default: no new
   * privileges, every capability dropped, a read-only root with a small
   * /tmp, memory, pids and CPU ceilings, and the port on the host's loopback.
   */
  public static createBody(spec: ContainerSpec): Record<string, any> {
    const host: Record<string, any> = {
      Mounts: spec.mounts.map((m) => ({
        Type: m.type ?? "bind",
        Source: m.source,
        Target: m.target,
        ReadOnly: Boolean(m.readOnly),
      })),
      RestartPolicy: { Name: spec.noRestart ? "no" : "always" },
      Init: true,
      SecurityOpt: ["no-new-privileges:true"],
      LogConfig: DockerClient.LOG_CONFIG,
    };
    if (spec.dropCapabilities) host.CapDrop = ["ALL"];
    if (spec.addCapabilities?.length) host.CapAdd = [...spec.addCapabilities];
    if (spec.noNetwork) host.NetworkMode = "none";
    else if (spec.hostNetwork) host.NetworkMode = "host";
    else if (spec.network) host.NetworkMode = spec.network;
    if (spec.dns?.length) host.Dns = [...spec.dns];
    if (spec.readOnlyRootfs) {
      host.ReadonlyRootfs = true;
      host.Tmpfs = { "/tmp": "rw,noexec,nosuid,size=64m" };
    }
    if (spec.memoryBytes) host.Memory = spec.memoryBytes;
    if (spec.pidsLimit) host.PidsLimit = spec.pidsLimit;
    if (spec.nanoCpus) host.NanoCpus = spec.nanoCpus;
    const body: Record<string, any> = {
      Image: spec.image,
      Env: Object.entries(spec.env)
        .map(([k, v]) => `${k}=${v}`)
        .sort(),
      Labels: {
        [DockerClient.DOCKER_KEY_LABEL]: spec.key,
        ...spec.extraLabels,
      },
      StopTimeout: spec.stopGraceSeconds ?? 30,
      HostConfig: host,
    };
    if (spec.network && !spec.hostNetwork && !spec.noNetwork) {
      body.NetworkingConfig = {
        EndpointsConfig: {
          [spec.network]: {
            ...(spec.ipv4Address
              ? { IPAMConfig: { IPv4Address: spec.ipv4Address } }
              : {}),
            ...(spec.networkAliases?.length
              ? { Aliases: spec.networkAliases }
              : {}),
          },
        },
      };
    }
    if (spec.user) body.User = spec.user;
    if (spec.cmd?.length) body.Cmd = spec.cmd;
    if (spec.workDir) body.WorkingDir = spec.workDir;
    if (spec.ports?.length) {
      const exposed: Record<string, Record<string, never>> = {};
      const bindings: Record<
        string,
        Array<{ HostIp: string; HostPort: string }>
      > = {};
      for (const mapping of spec.ports) {
        const port = `${mapping.containerPort}/tcp`;
        exposed[port] = {};
        const hostPort =
          mapping.hostPort === undefined || mapping.hostPort === 0
            ? "0"
            : String(mapping.hostPort);
        bindings[port] = [{ HostIp: "127.0.0.1", HostPort: hostPort }];
      }
      body.ExposedPorts = exposed;
      host.PortBindings = bindings;
    } else if (spec.port) {
      const port = `${spec.port}/tcp`;
      body.ExposedPorts = { [port]: {} };
      const hostPort =
        spec.hostPort === undefined ? String(spec.port) : String(spec.hostPort);
      host.PortBindings = {
        [port]: [{ HostIp: "127.0.0.1", HostPort: hostPort }],
      };
    }
    return body;
  }

  /**
   * The definition's hash, which says whether a running container is the one
   * Bay would create now. `BAY_REPLICAS` is left out: it is the count when the
   * replica started, and a scale must not make every sibling look changed.
   * `BAY_REPLICA_INDEX` is too: the container's name already carries it, and
   * an app started by a Bay from before replicas would otherwise look changed
   * and be restarted on the upgrade.
   */
  public static specHash(spec: ContainerSpec): string {
    const {
      BAY_REPLICAS: _count,
      BAY_REPLICA_INDEX: _index,
      ...env
    } = spec.env;
    return createHash("sha256")
      .update(DockerClient.stable(DockerClient.createBody({ ...spec, env })))
      .digest("hex");
  }

  /**
   * The pull endpoint's `fromImage` and `tag`. The tag is never empty: an
   * empty one asks for every tag of the repository.
   */
  public static splitImageRef(ref: string): [string, string] {
    const at = ref.indexOf("@");
    if (at >= 0) {
      let name = ref.slice(0, at);
      const colon = name.lastIndexOf(":");
      if (colon > name.lastIndexOf("/")) name = name.slice(0, colon);
      return [name, ref.slice(at + 1)];
    }
    const colon = ref.lastIndexOf(":");
    if (colon > ref.lastIndexOf("/"))
      return [ref.slice(0, colon), ref.slice(colon + 1)];
    return [ref, "latest"];
  }

  /** Docker's multiplexed log stream (8-byte frame headers) as lines. */
  public static parseDockerLogs(stream: Uint8Array): LogLine[] {
    const lines: LogLine[] = [];
    const view = Buffer.from(stream);
    let at = 0;
    const push = (kind: number, text: string) => {
      for (const line of text.split("\n")) {
        if (line)
          lines.push({ stream: kind === 2 ? "stderr" : "stdout", text: line });
      }
    };
    // A TTY container sends a raw stream with no frames.
    if (
      view.length >= 8 &&
      (view[0] === 1 || view[0] === 2) &&
      view[1] === 0 &&
      view[2] === 0 &&
      view[3] === 0
    ) {
      while (at + 8 <= view.length) {
        const kind = view[at]!;
        const size = view.readUInt32BE(at + 4);
        push(kind, view.subarray(at + 8, at + 8 + size).toString("utf8"));
        at += 8 + size;
      }
      return lines;
    }
    push(1, view.toString("utf8"));
    return lines;
  }

  public readonly socket: string;
  protected http?: HttpClient;

  constructor(socket = DockerClient.dockerSocket(), http?: HttpClient) {
    this.socket = socket;
    this.http = http;
  }

  protected get client(): HttpClient {
    this.http ??= Alepha.create().inject(HttpClient);
    return this.http;
  }

  public async request(
    method: string,
    path: string,
    options: {
      query?: Record<string, string>;
      body?: unknown;
      headers?: Record<string, string>;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<Response> {
    const query = options.query ? `?${new URLSearchParams(options.query)}` : "";
    const response = await this.client.fetchRaw(
      `http://docker/v${DockerClient.DOCKER_API_VERSION}${path}${query}`,
      {
        method,
        unix: this.socket,
        headers: {
          ...(options.body === undefined
            ? {}
            : { "content-type": "application/json" }),
          ...options.headers,
        },
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        timeout: options.timeoutMs ?? DockerClient.CALL_TIMEOUT,
        signal: options.signal,
      },
    );
    if (response.status >= 400) {
      const text = await response.text();
      let message = text.trim();
      try {
        message = JSON.parse(text).message ?? message;
      } catch {}
      throw new DockerError({ status: response.status, detail: message });
    }
    return response;
  }

  public async json<T = any>(
    method: string,
    path: string,
    options?: Parameters<DockerClient["request"]>[2],
  ): Promise<T> {
    const response = await this.request(method, path, options);
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /**
   * Create `spec`'s network unless one of that name exists; an existing one
   * is checked against the subnet, so a network made by hand that Bay's
   * nftables table would not match is reported, never used.
   */
  public async ensureNetwork(spec: NetworkSpec): Promise<void> {
    const found = await this.json("GET", `/networks/${spec.name}`).catch(
      (error) => {
        if (error instanceof DockerError && error.data.status === 404)
          return undefined;
        throw error;
      },
    );
    if (found) {
      const subnet = found.IPAM?.Config?.[0]?.Subnet;
      const bridge = found.Options?.["com.docker.network.bridge.name"];
      if (subnet !== spec.subnet || bridge !== spec.bridge) {
        throw new DockerError({
          status: 409,
          detail: `network ${spec.name} exists with subnet ${subnet ?? "none"} and bridge ${bridge ?? "none"}, not ${spec.subnet} on ${spec.bridge}: remove it (docker network rm ${spec.name})`,
        });
      }
      return;
    }
    await this.request("POST", "/networks/create", {
      body: {
        Name: spec.name,
        Driver: "bridge",
        EnableIPv6: false,
        Internal: false,
        Labels: { [DockerClient.DOCKER_KEY_LABEL]: spec.name },
        Options: {
          "com.docker.network.bridge.name": spec.bridge,
          "com.docker.network.bridge.enable_icc": "false",
        },
        IPAM: { Config: [{ Subnet: spec.subnet, Gateway: spec.gateway }] },
      },
    });
  }

  /** Remove a network; one that is gone is not an error. */
  public async removeNetwork(name: string): Promise<void> {
    await this.request("DELETE", `/networks/${name}`).catch((error) => {
      if (error instanceof DockerError && error.data.status === 404) return;
      throw error;
    });
  }

  /** Whether the daemon answers, and its API version and server version. */
  public async info(): Promise<{
    serverVersion: string;
    apiVersion: string;
    os: string;
  }> {
    const version = await this.json("GET", "/version");
    return {
      serverVersion: version.Version,
      apiVersion: version.ApiVersion,
      os: version.Os,
    };
  }

  /** Pull the image when the daemon lacks it; one already held is never pulled again. */
  public async ensureImage(
    image: string,
    auth?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      await this.request("GET", `/images/${encodeURIComponent(image)}/json`, {
        signal,
      });
      return;
    } catch (error) {
      if (!(error instanceof DockerError) || error.data.status !== 404)
        throw error;
    }
    await this.pull(image, auth, signal);
  }

  /** Pull `ref` and answer `tag@digest` it now resolves to. */
  public async resolveDigest(
    tag: string,
    auth?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    await this.pull(tag, auth, signal);
    const [from] = DockerClient.splitImageRef(tag);
    const info = await this.json(
      "GET",
      `/images/${encodeURIComponent(tag)}/json`,
      { signal },
    );
    const norm = (r: string) =>
      r.replace(/^docker\.io\//, "").replace(/^library\//, "");
    for (const repoDigest of (info.RepoDigests ?? []) as string[]) {
      const [repo, digest] = repoDigest.split("@");
      if (digest && norm(repo!) === norm(from)) return `${tag}@${digest}`;
    }
    throw new AlephaError(`${tag} has no registry digest after a pull`);
  }

  protected async pull(
    image: string,
    auth?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const [fromImage, tag] = DockerClient.splitImageRef(image);
    const response = await this.request("POST", "/images/create", {
      query: { fromImage, tag },
      headers: auth ? { "X-Registry-Auth": auth } : undefined,
      timeoutMs: DockerClient.PULL_TIMEOUT,
      signal,
    });
    for (const line of (await response.text()).split("\n")) {
      try {
        const error = JSON.parse(line).error;
        if (error) throw new AlephaError(`pull ${image}: ${error}`);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("pull "))
          throw error;
      }
    }
  }

  public async removeImage(ref: string): Promise<void> {
    await this.request("DELETE", `/images/${encodeURIComponent(ref)}`).catch(
      (error) => {
        if (!(error instanceof DockerError) || error.data.status !== 404)
          throw error;
      },
    );
  }

  public async inspect(name: string): Promise<Record<string, any> | undefined> {
    try {
      return await this.json("GET", `/containers/${name}/json`);
    } catch (error) {
      if (error instanceof DockerError && error.data.status === 404)
        return undefined;
      throw error;
    }
  }

  /** Create and start `name` from `spec`, replacing any container of that name. */
  public async create(
    name: string,
    spec: ContainerSpec,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.removeContainer(name);
    await this.ensureImage(spec.image, spec.registryAuth, signal);
    const body = DockerClient.createBody(spec);
    body.Labels[DockerClient.DOCKER_SPEC_LABEL] = DockerClient.specHash(spec);
    await this.request("POST", "/containers/create", {
      query: { name },
      body,
      timeoutMs: DockerClient.START_TIMEOUT,
      signal,
    });
    await this.request("POST", `/containers/${name}/start`, {
      timeoutMs: DockerClient.START_TIMEOUT,
      signal,
    });
  }

  /**
   * `volumes` takes the anonymous volumes the image declared with it, which
   * Docker otherwise keeps for ever: for a throwaway container only, since
   * they may hold what an app wrote. A named volume is never removed.
   */
  public async removeContainer(
    name: string,
    options: { volumes?: boolean } = {},
  ): Promise<void> {
    await this.request("DELETE", `/containers/${name}`, {
      query: { force: "true", ...(options.volumes ? { v: "true" } : {}) },
    }).catch((error) => {
      if (!(error instanceof DockerError) || error.data.status !== 404)
        throw error;
    });
  }

  /** List container IDs (running or stopped) carrying `label` (e.g. `k=v`). */
  public async listByLabel(label: string): Promise<string[]> {
    const list = await this.json<Array<{ Id: string }>>(
      "GET",
      "/containers/json",
      {
        query: {
          all: "true",
          filters: JSON.stringify({ label: [label] }),
        },
      },
    );
    return (list ?? []).map((c) => c.Id);
  }

  /** SIGTERM, then SIGKILL past `graceSeconds`; no container or a stopped one is fine. */
  public async stop(name: string, graceSeconds: number): Promise<void> {
    await this.request("POST", `/containers/${name}/stop`, {
      query: { t: String(graceSeconds) },
      timeoutMs: graceSeconds * 1000 + DockerClient.STOP_MARGIN,
    }).catch((error) => {
      if (
        !(error instanceof DockerError) ||
        (error.data.status !== 404 && error.data.status !== 304)
      )
        throw error;
    });
  }

  /** Stop and turn the restart policy off, so it stays down across a reboot. */
  public async park(name: string, graceSeconds: number): Promise<void> {
    await this.request("POST", `/containers/${name}/update`, {
      body: { RestartPolicy: { Name: "no" } },
    }).catch((error) => {
      if (!(error instanceof DockerError) || error.data.status !== 404)
        throw error;
    });
    await this.stop(name, graceSeconds);
  }

  public async rename(from: string, to: string): Promise<void> {
    await this.request("POST", `/containers/${from}/rename`, {
      query: { name: to },
    });
  }

  /** "running", "restarting", "exited", ... or "absent". */
  public async state(name: string): Promise<string> {
    const info = await this.inspect(name);
    if (!info) return "absent";
    if (info.State?.Restarting) return "restarting";
    return String(info.State?.Status ?? "unknown");
  }

  public async running(name: string): Promise<boolean> {
    const info = await this.inspect(name);
    return Boolean(info?.State?.Running && !info.State.Restarting);
  }

  /**
   * Whether the running container is the one `spec` would create now:
   * undefined when it is, the reason otherwise.
   */
  public async adoptable(
    name: string,
    spec: ContainerSpec,
  ): Promise<string | undefined> {
    const info = await this.inspect(name);
    if (!info?.State?.Running || info.State.Restarting) return "not running";
    const label = info.Config?.Labels?.[DockerClient.DOCKER_SPEC_LABEL];
    if (!label) return "no label";
    if (label !== DockerClient.specHash(spec)) return "spec changed";
    const image = await this.json(
      "GET",
      `/images/${encodeURIComponent(spec.image)}/json`,
    ).catch(() => undefined);
    if (!image?.Id || image.Id !== info.Image) return "image changed";
    return undefined;
  }

  /**
   * Returns containerPort -> hostPort mappings from `NetworkSettings.Ports`
   * for a running container (#Q5505).
   */
  public async publishedPorts(name: string): Promise<Map<number, number>> {
    const info = await this.inspect(name);
    const out = new Map<number, number>();
    const ports = info?.NetworkSettings?.Ports as
      | Record<string, Array<{ HostIp?: string; HostPort?: string }> | null>
      | undefined;
    if (!ports) return out;
    for (const [key, bindings] of Object.entries(ports)) {
      const containerPort = Number.parseInt(key.split("/")[0] ?? "", 10);
      const hostPort = Number.parseInt(bindings?.[0]?.HostPort ?? "", 10);
      if (
        Number.isInteger(containerPort) &&
        Number.isInteger(hostPort) &&
        hostPort > 0
      ) {
        out.set(containerPort, hostPort);
      }
    }
    return out;
  }

  /**
   * Wait for the image's own healthcheck. `declared` false when the image
   * has none, and the caller probes the port instead.
   */
  public async waitHealthy(
    name: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ declared: boolean; error?: string }> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      if (signal?.aborted) {
        return {
          declared: true,
          error: "aborted while waiting for healthcheck",
        };
      }
      const info = await this.inspect(name);
      const health = info?.State?.Health;
      if (!health) return { declared: false };
      const last = String(health.Log?.at(-1)?.Output ?? "").trim();
      if (health.Status === "healthy") return { declared: true };
      if (health.Status === "unhealthy")
        return {
          declared: true,
          error: `the image's healthcheck reports unhealthy: ${last}`,
        };
      if (performance.now() > deadline)
        return {
          declared: true,
          error: `the image's healthcheck did not pass within ${timeoutMs / 1000}s: ${last}`,
        };
      await Bun.sleep(500);
    }
  }

  /** The tail of a container's output; `timestamps` prefixes each line with Docker's RFC 3339 time. */
  public async logs(
    name: string,
    tail: number,
    timestamps = false,
  ): Promise<LogLine[]> {
    const response = await this.request("GET", `/containers/${name}/logs`, {
      query: {
        stdout: "1",
        stderr: "1",
        tail: String(tail),
        ...(timestamps ? { timestamps: "1" } : {}),
      },
    });
    return DockerClient.parseDockerLogs(
      new Uint8Array(await response.arrayBuffer()),
    );
  }

  /** How many times Docker restarted the container after it died: 0 when absent. */
  public async restartCount(name: string): Promise<number> {
    const info = await this.inspect(name);
    return Number(info?.RestartCount ?? 0);
  }

  /**
   * What a running container measures: when it started, how many times Docker
   * restarted it, and the memory it uses now. Empty when it is not running,
   * and without what Docker did not answer in time: the machine's report never
   * waits on a slow container, and never carries a zero nobody measured.
   */
  public async gauges(name: string): Promise<ContainerGauges> {
    const timeoutMs = DockerClient.GAUGES_TIMEOUT;
    const [info, stats] = await Promise.all([
      this.json("GET", `/containers/${name}/json`, { timeoutMs }).catch(
        () => undefined,
      ),
      // `one-shot` skips the second sample Docker takes for a CPU rate.
      this.json("GET", `/containers/${name}/stats`, {
        query: { stream: "false", "one-shot": "true" },
        timeoutMs,
      }).catch(() => undefined),
    ]);
    if (!info?.State?.Running || info.State.Restarting) return {};
    const memoryBytes = DockerClient.memoryInUse(stats?.memory_stats);
    return {
      ...(info.State.StartedAt
        ? { startedAt: String(info.State.StartedAt) }
        : {}),
      restarts: Number(info.RestartCount ?? 0),
      ...(memoryBytes === undefined ? {} : { memoryBytes }),
    };
  }

  /**
   * The memory in use as `docker stats` counts it: without the page cache the
   * kernel can drop, under its cgroup v1 or v2 name.
   */
  public static memoryInUse(
    memory:
      | { usage?: number; stats?: Record<string, number | undefined> }
      | undefined,
  ): number | undefined {
    if (!memory?.usage) return undefined;
    const cache =
      memory.stats?.total_inactive_file ?? memory.stats?.inactive_file ?? 0;
    return cache < memory.usage ? memory.usage - cache : memory.usage;
  }

  /**
   * One service's figures from its replicas': up since the oldest one started,
   * restarts and memory summed. When Docker gave no memory for one of them,
   * none is given: a partial sum reads as the whole.
   */
  public static sumGauges(all: ContainerGauges[]): ContainerGauges {
    const running = all.filter((g) => g.startedAt !== undefined);
    if (!running.length) return {};
    const memory = running.map((g) => g.memoryBytes);
    return {
      startedAt: running.map((g) => g.startedAt!).toSorted()[0],
      restarts: running.reduce((n, g) => n + (g.restarts ?? 0), 0),
      ...(memory.every((m) => m !== undefined)
        ? { memoryBytes: memory.reduce((n, m) => n + m, 0) }
        : {}),
    };
  }
}
