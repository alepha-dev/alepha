import { existsSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import { AlephaError } from "alepha";

import { ComposeRefusal } from "../errors/BayErrors.ts";
import { parseXLore, type XLore } from "../helpers/xlore.ts";
import { ComposeRunner } from "./ComposeRunner.ts";

export { ComposeRefusal };

type Tree = Record<string, any>;

/** A container port a service published, as Bay rewrote it. */
export interface PublishedPort {
  target: number;
  hostPort: number;
}

/** What Bay applies on top of the user's compose file. */
export interface StackPlan {
  /** Every Compose service's container name, after the stack environment. */
  containerNames: Record<string, string>;
  images: Record<string, string>;
  ports: Record<string, PublishedPort[]>;
  /** The app services Bay runs itself, parked in a profile Compose never starts. */
  apps: string[];
}

/**
 * A compose file read, validated and normalised for one stack environment.
 */
export class LoadedStack {
  /** The compose file names Compose itself looks for, in its order. */
  public static readonly COMPOSE_NAMES = [
    "compose.yaml",
    "compose.yml",
    "docker-compose.yaml",
    "docker-compose.yml",
  ];
  /** Stands in for an app service's image while Compose reads the file. */
  public static readonly APP_PLACEHOLDER_IMAGE = "bay.invalid/app-service";
  /** Parks app services in the override: a profile nobody activates. */
  public static readonly APP_SERVICE_PROFILE = "bay-app-service";
  /**
   * The service keys Bay accepts. Any other is refused, so a key a later
   * Compose adds is refused until somebody has read what it reaches: a list
   * of refused keys let `use_api_socket` hand a stack the Docker socket
   * (#Q6395). Some are accepted for certain values only, see `validate`.
   */
  protected static readonly SERVICE_KEYS = new Set([
    "annotations",
    "attach",
    "blkio_config",
    "cap_drop",
    "cgroup",
    "command",
    "configs",
    "cpu_count",
    "cpu_percent",
    "cpu_period",
    "cpu_quota",
    "cpu_rt_period",
    "cpu_rt_runtime",
    "cpu_shares",
    "cpus",
    "cpuset",
    "depends_on",
    "deploy",
    "develop",
    "dns",
    "dns_opt",
    "dns_search",
    "domainname",
    "entrypoint",
    "env_file",
    "environment",
    "expose",
    "extends",
    "extra_hosts",
    "gpus",
    "group_add",
    "healthcheck",
    "hostname",
    "image",
    "init",
    "ipc",
    "isolation",
    "label_file",
    "labels",
    "links",
    "logging",
    "mac_address",
    "mem_limit",
    "mem_reservation",
    "mem_swappiness",
    "memswap_limit",
    "network_mode",
    "networks",
    "oom_kill_disable",
    "oom_score_adj",
    "pid",
    "pids_limit",
    "platform",
    "ports",
    "post_start",
    "pre_stop",
    "privileged",
    "profiles",
    "pull_policy",
    "pull_refresh_after",
    "read_only",
    "restart",
    "runtime",
    "scale",
    "secrets",
    "shm_size",
    "stdin_open",
    "stop_grace_period",
    "stop_signal",
    "storage_opt",
    "tmpfs",
    "tty",
    "ulimits",
    "user",
    "userns_mode",
    "uts",
    "volumes",
    "volumes_from",
    "working_dir",
  ]);
  /**
   * The keys refused with a reason of their own. `devices` and the ones after
   * it reach the host as surely as `privileged`: a raw disk, a capability that
   * mounts it, a profile switched off, the host's cgroup or a kernel knob.
   */
  protected static readonly REFUSED_KEYS: Record<string, string> = {
    container_name:
      "container_name is not allowed: Bay names containers after the stack environment, so staging and production never collide",
    build:
      "build is not allowed: Bay builds nothing on the host; push an image or an archive instead",
    use_api_socket:
      "use_api_socket is not allowed: it mounts the Docker socket, which is root on the host",
    provider:
      "provider is not allowed: Compose runs it as a program on the host, outside any container",
    external_links:
      "external_links is not allowed: it reaches a container outside the stack",
    devices: "devices is not allowed on Bay",
    device_cgroup_rules: "device_cgroup_rules is not allowed on Bay",
    cap_add: "cap_add is not allowed on Bay",
    security_opt: "security_opt is not allowed on Bay",
    sysctls: "sysctls is not allowed on Bay",
    cgroup_parent: "cgroup_parent is not allowed on Bay",
  };
  /** The lifecycle hooks, and what one may carry: `privileged` only as `false`. */
  protected static readonly HOOKS = ["post_start", "pre_stop"];
  protected static readonly HOOK_KEYS = new Set([
    "command",
    "environment",
    "privileged",
    "user",
    "working_dir",
  ]);
  protected static readonly PREPARED_FILE = ".bay-compose.yml";
  protected static readonly OVERRIDE_FILE = ".bay-override.yml";
  /**
   * What a service may write under each key that picks a namespace, beside
   * `service:<name>` where Compose resolves it to one of the stack's own. A
   * closed list, since Docker reads any other `network_mode` as the name of
   * a network: `crm-production_default` would put a staging container beside
   * production's database. `bridge` is left out on purpose: it is the network
   * every container outside a stack shares, standalone apps included.
   */
  protected static readonly NAMESPACES: Record<
    string,
    { values: string[]; service: boolean }
  > = {
    network_mode: { values: ["none"], service: true },
    pid: { values: [], service: true },
    ipc: { values: ["none", "private", "shareable"], service: true },
    userns_mode: { values: [], service: false },
    uts: { values: [], service: false },
    cgroup: { values: ["private"], service: false },
  };
  protected static readonly VARIABLE_REF =
    /\$\$|\$\{([^}]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

  /** The compose file at a bundle's root. */
  public static composeFile(dir: string): string {
    for (const name of LoadedStack.COMPOSE_NAMES) {
      const path = join(dir, name);
      if (existsSync(path)) return path;
    }
    throw new ComposeRefusal(
      "the bundle has no compose file at its root (compose.yaml, compose.yml, docker-compose.yaml or docker-compose.yml)",
    );
  }

  /**
   * The variables a compose file needs with no value and no default. Compose
   * blanks them with a warning nobody reads, and a service then starts with an
   * empty password.
   */
  public static unsetVariables(
    text: string,
    vars: Record<string, string>,
  ): string[] {
    const missing = new Set<string>();
    for (const m of text.matchAll(LoadedStack.VARIABLE_REF)) {
      if (m[0] === "$$") continue;
      let name = m[2] ?? "";
      let hasDefault = false;
      if (m[0].startsWith("${")) {
        const inner = m[1] ?? "";
        const i = inner.search(/[:\-?]/);
        if (i < 0) name = inner;
        else {
          name = inner.slice(0, i);
          const op = inner.slice(i);
          hasDefault = op.startsWith(":-") || op.startsWith("-");
        }
      }
      if (!name || hasDefault) continue;
      if (!(name in vars)) missing.add(name);
    }
    return [...missing].sort();
  }

  protected static isMap(v: unknown): v is Tree {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  protected static bundleProblem(
    dir: string,
    what: string,
    src: string,
    optional = false,
  ): string | undefined {
    if (src.startsWith("~"))
      return `${what} ${src} is outside the bundle: only files the bundle carries can be used`;
    const path = isAbsolute(src) ? src : join(dir, src);
    const rel = relative(dir, path);
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
      return `${what} ${src} is outside the bundle: only files the bundle carries can be used`;
    if (!optional && !existsSync(path))
      return `${what} ./${rel} is not in the bundle: add it next to the compose file`;
    return undefined;
  }

  /**
   * The keys of a service or a hook Bay does not know. An `x-` key is an
   * extension, which Compose itself ignores.
   */
  protected static unknownKeys(keys: string[], known: Set<string>): string[] {
    return keys.filter((key) => !known.has(key) && !key.startsWith("x-"));
  }

  protected static envFiles(
    v: unknown,
  ): Array<{ path: string; optional: boolean }> {
    const entries = Array.isArray(v) ? v : v === undefined ? [] : [v];
    return entries.flatMap((e) =>
      typeof e === "string"
        ? [{ path: e, optional: false }]
        : LoadedStack.isMap(e) && typeof e.path === "string"
          ? [{ path: e.path, optional: e.required === false }]
          : [],
    );
  }

  protected static toInt(v: unknown): number {
    return typeof v === "number"
      ? Math.trunc(v)
      : typeof v === "string"
        ? Number.parseInt(v, 10) || 0
        : 0;
  }

  public static renderOverride(plan: StackPlan): string {
    const q = (s: string) => JSON.stringify(s);
    const names = [
      ...new Set([...Object.keys(plan.containerNames), ...plan.apps]),
    ].sort();
    const lines = [
      "# Written by Bay: its changes on top of the stack's own compose file.",
      "services:",
    ];
    for (const name of names) {
      lines.push(`  ${q(name)}:`);
      if (plan.apps.includes(name)) {
        lines.push(`    profiles: [${q(LoadedStack.APP_SERVICE_PROFILE)}]`);
        continue;
      }
      lines.push(`    container_name: ${q(plan.containerNames[name]!)}`);
      if (plan.images[name]) lines.push(`    image: ${q(plan.images[name]!)}`);
      lines.push("    ports: !override");
      const ports = plan.ports[name] ?? [];
      if (!ports.length) lines.push("      []");
      for (const p of ports)
        lines.push(`      - ${q(`127.0.0.1:${p.hostPort}:${p.target}`)}`);
    }
    return `${lines.join("\n")}\n`;
  }

  public model: Tree = {};
  public services: string[] = [];
  public raw: Record<string, Tree> = {};
  /**
   * Each service's keys as the file writes them: Compose folds some into
   * others (`label_file` into `labels`), and the model no longer shows them.
   */
  public writtenKeys: Record<string, string[]> = {};
  public prepared = "";
  public readonly dir: string;
  public readonly project: string;
  public readonly vars: Record<string, string>;
  protected readonly runner: ComposeRunner;

  constructor(
    dir: string,
    project: string,
    vars: Record<string, string>,
    runner = new ComposeRunner(),
  ) {
    this.dir = dir;
    this.project = project;
    this.vars = vars;
    this.runner = runner;
  }

  public static async load(
    dir: string,
    project: string,
    vars: Record<string, string>,
    runner = new ComposeRunner(),
  ): Promise<LoadedStack> {
    const loaded = new LoadedStack(dir, project, vars, runner);
    const text = await Bun.file(LoadedStack.composeFile(dir)).text();
    const missing = LoadedStack.unsetVariables(text, vars);
    if (missing.length)
      throw new ComposeRefusal(
        `the compose file uses ${missing.map((n) => `\${${n}}`).join(", ")} with no value and no default: set ${missing.length === 1 ? "it" : "them"} with \`bay stacks env <stack/env> --set NAME=value\`, or give a default (\${NAME:-value})`,
      );
    let doc: Tree;
    try {
      doc = (Bun.YAML.parse(text) ?? {}) as Tree;
    } catch (error) {
      throw new ComposeRefusal(
        `the compose file is not valid YAML: ${(error as Error).message}`,
      );
    }
    if (!LoadedStack.isMap(doc))
      throw new ComposeRefusal("the compose file is not a mapping");
    const services = LoadedStack.isMap(doc.services) ? doc.services : {};
    for (const [name, svc] of Object.entries(services)) {
      if (LoadedStack.isMap(svc)) loaded.writtenKeys[name] = Object.keys(svc);
      if (LoadedStack.isMap(svc) && svc["x-lore"] !== undefined) {
        if (!LoadedStack.isMap(svc["x-lore"]))
          throw new ComposeRefusal(`service ${name}: x-lore must be a mapping`);
        loaded.raw[name] = svc["x-lore"];
      }
    }

    const problems: string[] = [];
    if (doc.include !== undefined)
      problems.push(
        "include is not allowed: Bay reads one compose file, and an include can read another environment's variables",
      );
    for (const name of Object.keys(services).sort()) {
      const svc = LoadedStack.isMap(services[name]) ? services[name] : {};
      const say = (m: string) => problems.push(`service ${name}: ${m}`);
      if (LoadedStack.isMap(svc.extends) && svc.extends.file !== undefined)
        say(
          "extends.file is not allowed: Bay reads one compose file; extend a service of this one",
        );
      // Compose reads both from the host's disk.
      for (const key of ["env_file", "label_file"])
        for (const f of LoadedStack.envFiles(svc[key])) {
          if (f.path.includes("$"))
            say(
              `${key} ${f.path} cannot use a variable: Bay has to see where it points`,
            );
          else {
            const p = LoadedStack.bundleProblem(dir, key, f.path, f.optional);
            if (p) say(p);
          }
        }
    }
    for (const key of Object.keys(vars).sort())
      if (key.startsWith("COMPOSE_"))
        problems.push(
          `variable ${key} is not allowed: a COMPOSE_ name configures Compose itself: unset it with \`bay stacks env <stack/env> --unset ${key}\``,
        );
    if (problems.length)
      throw new ComposeRefusal(
        `the compose file cannot run on Bay:\n  ${problems.join("\n  ")}`,
      );

    // App services carry no image: a placeholder lets Compose read the file.
    let changed = false;
    for (const [name, x] of Object.entries(loaded.raw)) {
      const svc = services[name];
      if (
        x.app !== undefined &&
        LoadedStack.isMap(svc) &&
        svc.image === undefined
      ) {
        svc.image = LoadedStack.APP_PLACEHOLDER_IMAGE;
        changed = true;
      }
    }
    loaded.prepared = changed ? JSON.stringify(doc) : text;

    let out: string;
    try {
      out = await runner.run(
        dir,
        project,
        ["--file", "-", "config", "--format", "json"],
        { vars, stdin: loaded.prepared, timeoutMs: 60_000 },
      );
    } catch (error) {
      throw new ComposeRefusal(
        `compose refused the file: ${(error as Error).message.split("\n").slice(1).join("\n")}`,
      );
    }
    loaded.model = JSON.parse(out) as Tree;
    loaded.services = Object.keys(loaded.model.services ?? {}).sort();
    if (!loaded.services.length)
      throw new ComposeRefusal("the compose file declares no service");
    return loaded;
  }

  public get serviceDefs(): Record<string, Tree> {
    return (this.model.services ?? {}) as Record<string, Tree>;
  }

  /** Every service's `x-lore`, and the dependencies Bay cannot honour. */
  public lore(): Record<string, XLore> {
    const out: Record<string, XLore> = {};
    for (const name of this.services)
      out[name] = parseXLore(name, this.raw[name]);
    for (const name of this.services) {
      if (out[name]!.app) continue;
      const deps = this.serviceDefs[name]?.depends_on;
      for (const dep of Object.keys(LoadedStack.isMap(deps) ? deps : {}))
        if (out[dep]?.app)
          throw new ComposeRefusal(
            `service ${name} depends on ${dep}, an app service: on Bay services start first and apps after them, so drop that depends_on`,
          );
    }
    return out;
  }

  /**
   * Refuse what would let a stack collide with another or reach past its
   * own boundary: fixed names, host namespaces, the Docker socket, paths
   * outside the bundle, foreign volumes and networks, builds, and any service
   * key Bay does not know.
   */
  public validate(): void {
    const problems: string[] = [];
    for (const name of this.services) {
      const svc = this.serviceDefs[name] ?? {};
      const say = (m: string) => problems.push(`service ${name}: ${m}`);
      const keys = [
        ...new Set([...(this.writtenKeys[name] ?? []), ...Object.keys(svc)]),
      ];
      for (const [key, message] of Object.entries(LoadedStack.REFUSED_KEYS))
        if (keys.includes(key)) say(message);
      for (const key of LoadedStack.unknownKeys(keys, LoadedStack.SERVICE_KEYS))
        if (!(key in LoadedStack.REFUSED_KEYS))
          say(`${key} is not allowed: Bay does not know this key`);
      if (svc.privileged === true) say("privileged is not allowed on Bay");
      for (const hook of LoadedStack.HOOKS)
        for (const entry of Array.isArray(svc[hook]) ? svc[hook] : []) {
          if (!LoadedStack.isMap(entry)) continue;
          if (entry.privileged === true)
            say(`${hook}: privileged is not allowed on Bay`);
          for (const key of LoadedStack.unknownKeys(
            Object.keys(entry),
            LoadedStack.HOOK_KEYS,
          ))
            say(`${hook}: ${key} is not allowed: Bay does not know this key`);
        }
      for (const [key, allowed] of Object.entries(LoadedStack.NAMESPACES)) {
        const v = svc[key];
        if (v === undefined || v === null || v === "") continue;
        const value = String(v);
        if (allowed.values.includes(value)) continue;
        if (allowed.service && /^service:./.test(value)) continue;
        const accepted = [
          ...allowed.values,
          ...(allowed.service ? ["service:<name>"] : []),
        ];
        say(
          `${key}: ${value} is not allowed on Bay: ${
            accepted.length
              ? `only ${accepted.join(", ")} can be used`
              : "leave it out"
          }`,
        );
      }
      for (const f of Array.isArray(svc.volumes_from) ? svc.volumes_from : [])
        if (typeof f === "string" && f.startsWith("container:"))
          say(
            `volumes_from: ${f} is not allowed: only a service of this stack can be named`,
          );
      if (svc.image === undefined && this.raw[name]?.app === undefined)
        say("has no image (and is not an x-lore app)");
      for (const v of Array.isArray(svc.volumes) ? svc.volumes : []) {
        if (!LoadedStack.isMap(v) || v.type !== "bind") continue;
        const src = String(v.source ?? "");
        if (src === "/var/run/docker.sock" || src.endsWith("/docker.sock")) {
          say(
            "mounting the Docker socket is not allowed: it is root on the host",
          );
          continue;
        }
        const p = LoadedStack.bundleProblem(this.dir, "bind mount", src);
        if (p) say(p);
      }
    }
    const volumes = LoadedStack.isMap(this.model.volumes)
      ? this.model.volumes
      : {};
    for (const name of Object.keys(volumes).sort())
      if (
        LoadedStack.isMap(volumes[name]) &&
        volumes[name].driver_opts !== undefined
      )
        problems.push(
          `volume ${name}: driver_opts is not allowed: they are mount options, and a bind through them reaches any host path`,
        );
    const networks = LoadedStack.isMap(this.model.networks)
      ? this.model.networks
      : {};
    problems.push(
      ...this.foreignNames("volume", volumes, "data"),
      ...this.foreignNames("network", networks, "services"),
    );
    for (const kind of ["secret", "config"]) {
      const section = LoadedStack.isMap(this.model[`${kind}s`])
        ? this.model[`${kind}s`]
        : {};
      for (const name of Object.keys(section).sort()) {
        const file = LoadedStack.isMap(section[name])
          ? section[name].file
          : undefined;
        if (typeof file !== "string" || !file) continue;
        const p = LoadedStack.bundleProblem(this.dir, "file", file);
        if (p) problems.push(`${kind} ${name}: ${p}`);
      }
    }
    if (problems.length)
      throw new ComposeRefusal(
        `the compose file cannot run on Bay:\n  ${problems.join("\n  ")}`,
      );
  }

  protected foreignNames(kind: string, section: Tree, reach: string): string[] {
    const out: string[] = [];
    for (const name of Object.keys(section).sort()) {
      const entry = LoadedStack.isMap(section[name]) ? section[name] : {};
      let key = "";
      if (entry.external === true) key = "external";
      else if (
        typeof entry.name === "string" &&
        entry.name &&
        entry.name !== `${this.project}_${name}`
      )
        key = "name";
      if (key)
        out.push(
          `${kind} ${name}: ${key} is not allowed: Bay names ${kind}s after the stack environment, so staging never reaches production's ${reach}`,
        );
    }
    return out;
  }

  /**
   * Publish every port on loopback, on a host port that stays the same
   * across redeploys: Docker publishes on every interface past the host
   * firewall by default, and two environments asking for 3000 would clash.
   */
  public async rewritePorts(
    allocate: (service: string, target: number) => Promise<number>,
  ): Promise<Record<string, PublishedPort[]>> {
    const out: Record<string, PublishedPort[]> = {};
    for (const name of this.services) {
      const svc = this.serviceDefs[name] ?? {};
      for (const port of Array.isArray(svc.ports) ? svc.ports : []) {
        if (!LoadedStack.isMap(port)) continue;
        const target = LoadedStack.toInt(port.target);
        if (!target) continue;
        const hostPort = await allocate(name, target);
        port.host_ip = "127.0.0.1";
        port.published = String(hostPort);
        (out[name] ??= []).push({ target, hostPort });
      }
    }
    return out;
  }

  /** Add a published container port a route or a TCP listener needs. */
  public publish(service: string, target: number): void {
    const svc = this.serviceDefs[service];
    if (!svc) return;
    const ports = Array.isArray(svc.ports) ? svc.ports : [];
    if (!ports.some((p: Tree) => LoadedStack.toInt(p?.target) === target))
      svc.ports = [...ports, { target, protocol: "tcp" }];
  }

  /** The first published container port of a service. */
  public firstPort(service: string): number {
    const ports = this.serviceDefs[service]?.ports;
    return Array.isArray(ports) && ports.length
      ? LoadedStack.toInt(ports[0]?.target)
      : 0;
  }

  /**
   * Pin every Compose service's image to a digest, written back into the
   * model: a tag means whatever the registry serves today, a pin is exactly
   * what ran. A reference already carrying a digest is kept as written.
   */
  public async pinImages(
    resolve: (image: string) => Promise<string>,
    local: (image: string) => Promise<string>,
  ): Promise<Record<string, string>> {
    const pinned: Record<string, string> = {};
    for (const name of this.services) {
      if (this.raw[name]?.app !== undefined) continue;
      const svc = this.serviceDefs[name]!;
      const image = typeof svc.image === "string" ? svc.image : "";
      if (!image) continue;
      let ref = image;
      if (!image.includes("@sha256:")) {
        try {
          ref = await (svc.pull_policy === "never" ? local : resolve)(image);
        } catch (error) {
          throw new AlephaError(`service ${name}: ${(error as Error).message}`);
        }
      }
      svc.image = ref;
      pinned[name] = ref;
    }
    return pinned;
  }

  /** The digests a revision recorded, for a rollback: never what a tag means today. */
  public setImages(pinned: Record<string, string>): void {
    for (const name of this.services) {
      if (this.raw[name]?.app !== undefined) continue;
      const ref = pinned[name];
      if (!ref)
        throw new AlephaError(`no digest was recorded for service ${name}`);
      this.serviceDefs[name]!.image = ref;
    }
  }

  /** Each named volume and the services mounting it. */
  public volumeMounts(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const name of this.services)
      for (const v of this.serviceDefs[name]?.volumes ?? [])
        if (
          LoadedStack.isMap(v) &&
          v.type === "volume" &&
          typeof v.source === "string"
        )
          (out[v.source] ??= []).push(name);
    return out;
  }

  /** Each service's definition, without what Bay rewrites on every deploy. */
  public comparable(lore: Record<string, XLore>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const name of this.services) {
      const { ports: _ports, ...rest } = this.serviceDefs[name] ?? {};
      out[name] = { ...rest, "x-lore": lore[name] };
    }
    return JSON.parse(JSON.stringify(out));
  }

  /** The Compose services with no healthcheck: `--wait` counts them ready once running. */
  public healthWarnings(lore: Record<string, XLore>): string[] {
    return this.services
      .filter(
        (n) => !lore[n]?.app && this.serviceDefs[n]?.healthcheck === undefined,
      )
      .map(
        (n) =>
          `service ${n} has no healthcheck: Bay counts it ready once it runs, which is not the same as serving`,
      );
  }

  /**
   * Apply the revision with Bay's override (container names, pinned images,
   * loopback ports, app services parked): services are recreated as their
   * definition changed, started in dependency order and waited for until
   * healthy; containers of services the revision dropped are removed.
   */
  public async up(plan: StackPlan, timeoutSeconds = 300): Promise<void> {
    if (!Object.keys(plan.containerNames).length) return;
    writeFileSync(join(this.dir, LoadedStack.PREPARED_FILE), this.prepared, {
      mode: 0o600,
    });
    writeFileSync(
      join(this.dir, LoadedStack.OVERRIDE_FILE),
      LoadedStack.renderOverride(plan),
      {
        mode: 0o600,
      },
    );
    await this.runner.run(
      this.dir,
      this.project,
      [
        "--file",
        LoadedStack.PREPARED_FILE,
        "--file",
        LoadedStack.OVERRIDE_FILE,
        "up",
        "--detach",
        "--remove-orphans",
        "--pull",
        "never",
        "--wait",
        "--wait-timeout",
        String(timeoutSeconds),
      ],
      { vars: this.vars, timeoutMs: (timeoutSeconds + 30) * 1000 },
    );
  }

  /** Start the Compose services of a revision `up` applied, through the same files. */
  public async startApplied(): Promise<void> {
    await this.runner.run(
      this.dir,
      this.project,
      [
        "--file",
        LoadedStack.PREPARED_FILE,
        "--file",
        LoadedStack.OVERRIDE_FILE,
        "start",
      ],
      { vars: this.vars },
    );
  }
}
