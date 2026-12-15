import { existsSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import { parseXLore, type XLore } from "./xlore.ts";

/** The compose file names Compose itself looks for, in its order. */
export const COMPOSE_NAMES = [
  "compose.yaml",
  "compose.yml",
  "docker-compose.yaml",
  "docker-compose.yml",
];

/** Stands in for an app service's image while Compose reads the file. */
export const APP_PLACEHOLDER_IMAGE = "bay.invalid/app-service";

/** Parks app services in the override: a profile nobody activates. */
export const APP_SERVICE_PROFILE = "bay-app-service";

const PREPARED_FILE = ".bay-compose.yml";
const OVERRIDE_FILE = ".bay-override.yml";

export class ComposeRefusal extends Error {}

type Tree = Record<string, any>;

/** The `docker` binary Compose runs through; a spec points it elsewhere. */
export const composeCommand = { bin: "docker" };

/** The compose file at a bundle's root. */
export const composeFile = (dir: string): string => {
  for (const name of COMPOSE_NAMES) {
    const path = join(dir, name);
    if (existsSync(path)) return path;
  }
  throw new ComposeRefusal(
    "the bundle has no compose file at its root (compose.yaml, compose.yml, docker-compose.yaml or docker-compose.yml)",
  );
};

/** What Compose runs with: enough to find the daemon, none of Bay's own variables. */
const minimalEnv = (vars: Record<string, string> = {}) => {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/",
  };
  if (process.env.DOCKER_HOST) env.DOCKER_HOST = process.env.DOCKER_HOST;
  return { ...env, ...vars };
};

/** Run `docker compose`: its stdout, or the last lines of what it printed. */
export const compose = async (
  dir: string,
  project: string,
  args: string[],
  options: {
    vars?: Record<string, string>;
    stdin?: string;
    timeoutMs?: number;
  } = {},
): Promise<string> => {
  const proc = Bun.spawn(
    [
      composeCommand.bin,
      "compose",
      "--project-name",
      project,
      "--project-directory",
      dir,
      ...args,
    ],
    {
      cwd: dir,
      env: minimalEnv(options.vars),
      stdin:
        options.stdin === undefined
          ? "ignore"
          : new TextEncoder().encode(options.stdin),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const timer = setTimeout(() => proc.kill(), options.timeoutMs ?? 5 * 60_000);
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  clearTimeout(timer);
  if (code !== 0) {
    const tail = `${out}\n${err}`.trim().split("\n").slice(-20).join("\n");
    throw new Error(`docker compose ${args.join(" ")} failed:\n${tail}`);
  }
  return out;
};

const VARIABLE_REF = /\$\$|\$\{([^}]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

/**
 * The variables a compose file needs with no value and no default. Compose
 * blanks them with a warning nobody reads, and a service then starts with an
 * empty password.
 */
export const unsetVariables = (
  text: string,
  vars: Record<string, string>,
): string[] => {
  const missing = new Set<string>();
  for (const m of text.matchAll(VARIABLE_REF)) {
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
};

const isMap = (v: unknown): v is Tree =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Why a path cannot be used, or undefined when it can: inside the bundle
 * and, unless optional, present there.
 */
const bundleProblem = (
  dir: string,
  what: string,
  src: string,
  optional = false,
): string | undefined => {
  if (src.startsWith("~"))
    return `${what} ${src} is outside the bundle: only files the bundle carries can be used`;
  const path = isAbsolute(src) ? src : join(dir, src);
  const rel = relative(dir, path);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
    return `${what} ${src} is outside the bundle: only files the bundle carries can be used`;
  if (!optional && !existsSync(path))
    return `${what} ./${rel} is not in the bundle: add it next to the compose file`;
  return undefined;
};

const envFiles = (v: unknown): Array<{ path: string; optional: boolean }> => {
  const entries = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return entries.flatMap((e) =>
    typeof e === "string"
      ? [{ path: e, optional: false }]
      : isMap(e) && typeof e.path === "string"
        ? [{ path: e.path, optional: e.required === false }]
        : [],
  );
};

/** A container port a service published, as Bay rewrote it. */
export interface PublishedPort {
  target: number;
  hostPort: number;
}

const toInt = (v: unknown): number =>
  typeof v === "number"
    ? Math.trunc(v)
    : typeof v === "string"
      ? Number.parseInt(v, 10) || 0
      : 0;

/**
 * A compose file read, validated and normalised for one stack environment.
 *
 * Compose does the parsing, normalisation and interpolation (`docker compose
 * config`), so Bay never disagrees with how Compose reads the file. What
 * Compose drops (`x-lore`) is read from the raw YAML; what it would blank
 * (an unset `${VAR}`) or act on while reading (`include`, `extends.file`,
 * `env_file` outside the bundle) is refused first. The interpolation sees the
 * stack's variables and nothing of Bay's environment.
 */
export class LoadedStack {
  public model: Tree = {};
  public services: string[] = [];
  public raw: Record<string, Tree> = {};
  public prepared = "";
  public readonly dir: string;
  public readonly project: string;
  public readonly vars: Record<string, string>;

  constructor(dir: string, project: string, vars: Record<string, string>) {
    this.dir = dir;
    this.project = project;
    this.vars = vars;
  }

  public static async load(
    dir: string,
    project: string,
    vars: Record<string, string>,
  ): Promise<LoadedStack> {
    const loaded = new LoadedStack(dir, project, vars);
    const text = await Bun.file(composeFile(dir)).text();
    const missing = unsetVariables(text, vars);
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
    if (!isMap(doc))
      throw new ComposeRefusal("the compose file is not a mapping");
    const services = isMap(doc.services) ? doc.services : {};
    for (const [name, svc] of Object.entries(services)) {
      if (isMap(svc) && svc["x-lore"] !== undefined) {
        if (!isMap(svc["x-lore"]))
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
      const svc = isMap(services[name]) ? services[name] : {};
      const say = (m: string) => problems.push(`service ${name}: ${m}`);
      if (isMap(svc.extends) && svc.extends.file !== undefined)
        say(
          "extends.file is not allowed: Bay reads one compose file; extend a service of this one",
        );
      for (const f of envFiles(svc.env_file)) {
        if (f.path.includes("$"))
          say(
            `env_file ${f.path} cannot use a variable: Bay has to see where it points`,
          );
        else {
          const p = bundleProblem(dir, "env_file", f.path, f.optional);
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
      if (x.app !== undefined && isMap(svc) && svc.image === undefined) {
        svc.image = APP_PLACEHOLDER_IMAGE;
        changed = true;
      }
    }
    loaded.prepared = changed ? JSON.stringify(doc) : text;

    let out: string;
    try {
      out = await compose(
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
      for (const dep of Object.keys(isMap(deps) ? deps : {}))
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
   * outside the bundle, foreign volumes and networks, builds.
   */
  public validate(): void {
    const problems: string[] = [];
    for (const name of this.services) {
      const svc = this.serviceDefs[name] ?? {};
      const say = (m: string) => problems.push(`service ${name}: ${m}`);
      if (svc.container_name !== undefined)
        say(
          "container_name is not allowed: Bay names containers after the stack environment, so staging and production never collide",
        );
      if (svc.build !== undefined)
        say(
          "build is not allowed: Bay builds nothing on the host; push an image or an archive instead",
        );
      if (svc.privileged === true) say("privileged is not allowed on Bay");
      // Each reaches the host as surely as `privileged`: a raw disk, a
      // capability that mounts it, a profile switched off, the host's
      // cgroup or a kernel knob.
      for (const key of [
        "devices",
        "device_cgroup_rules",
        "cap_add",
        "security_opt",
        "sysctls",
        "cgroup_parent",
      ])
        if (svc[key] !== undefined) say(`${key} is not allowed on Bay`);
      for (const key of [
        "network_mode",
        "pid",
        "ipc",
        "userns_mode",
        "uts",
        "cgroup",
      ]) {
        const v = typeof svc[key] === "string" ? (svc[key] as string) : "";
        if (v === "host") say(`${key}: host is not allowed on Bay`);
        else if (v.startsWith("container:"))
          say(
            `${key}: ${v} is not allowed: only a service of this stack can be named`,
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
        if (!isMap(v) || v.type !== "bind") continue;
        const src = String(v.source ?? "");
        if (src === "/var/run/docker.sock" || src.endsWith("/docker.sock")) {
          say(
            "mounting the Docker socket is not allowed: it is root on the host",
          );
          continue;
        }
        const p = bundleProblem(this.dir, "bind mount", src);
        if (p) say(p);
      }
    }
    const volumes = isMap(this.model.volumes) ? this.model.volumes : {};
    for (const name of Object.keys(volumes).sort())
      if (isMap(volumes[name]) && volumes[name].driver_opts !== undefined)
        problems.push(
          `volume ${name}: driver_opts is not allowed: they are mount options, and a bind through them reaches any host path`,
        );
    const networks = isMap(this.model.networks) ? this.model.networks : {};
    problems.push(
      ...this.foreignNames("volume", volumes, "data"),
      ...this.foreignNames("network", networks, "services"),
    );
    for (const kind of ["secret", "config"]) {
      const section = isMap(this.model[`${kind}s`])
        ? this.model[`${kind}s`]
        : {};
      for (const name of Object.keys(section).sort()) {
        const file = isMap(section[name]) ? section[name].file : undefined;
        if (typeof file !== "string" || !file) continue;
        const p = bundleProblem(this.dir, "file", file);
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
      const entry = isMap(section[name]) ? section[name] : {};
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
        if (!isMap(port)) continue;
        const target = toInt(port.target);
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
    if (!ports.some((p: Tree) => toInt(p?.target) === target))
      svc.ports = [...ports, { target, protocol: "tcp" }];
  }

  /** The first published container port of a service. */
  public firstPort(service: string): number {
    const ports = this.serviceDefs[service]?.ports;
    return Array.isArray(ports) && ports.length ? toInt(ports[0]?.target) : 0;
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
          throw new Error(`service ${name}: ${(error as Error).message}`);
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
      if (!ref) throw new Error(`no digest was recorded for service ${name}`);
      this.serviceDefs[name]!.image = ref;
    }
  }

  /** Each named volume and the services mounting it. */
  public volumeMounts(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const name of this.services)
      for (const v of this.serviceDefs[name]?.volumes ?? [])
        if (isMap(v) && v.type === "volume" && typeof v.source === "string")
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
    writeFileSync(join(this.dir, PREPARED_FILE), this.prepared, {
      mode: 0o600,
    });
    writeFileSync(join(this.dir, OVERRIDE_FILE), renderOverride(plan), {
      mode: 0o600,
    });
    await compose(
      this.dir,
      this.project,
      [
        "--file",
        PREPARED_FILE,
        "--file",
        OVERRIDE_FILE,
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
    await compose(
      this.dir,
      this.project,
      ["--file", PREPARED_FILE, "--file", OVERRIDE_FILE, "start"],
      { vars: this.vars },
    );
  }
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
 * The override file. `ports: !override` replaces the file's publications
 * rather than merging with them, which keeps `"3000:3000"` from also binding
 * every interface. Values are JSON strings, which YAML reads as the same
 * scalars, so no value can break the file.
 */
export const renderOverride = (plan: StackPlan): string => {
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
      lines.push(`    profiles: [${q(APP_SERVICE_PROFILE)}]`);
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
};
