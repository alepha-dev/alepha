import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import { ComposeServiceRules } from "@lore/core/machine";
import { AlephaError } from "alepha";

import { DockerClient } from "../apps/DockerClient.ts";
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
  /** The Compose services whose file sets no `logging`: Bay bounds their log. */
  boundLogs: string[];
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
  protected static readonly PREPARED_FILE = ".bay-compose.yml";
  protected static readonly OVERRIDE_FILE = ".bay-override.yml";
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
    // A revision runs again on a rollback, and a container that mounted part
    // of it may have left a link there: Compose and Docker would follow it.
    if (existsSync(path)) {
      const real = relative(realpathSync(dir), realpathSync(path));
      if (real === ".." || real.startsWith("../") || isAbsolute(real))
        return `${what} ./${rel} is a link to a path outside the bundle: only files the bundle carries can be used`;
    }
    return undefined;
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
      // JSON is YAML: the limit Bay gives an app's container.
      if (plan.boundLogs.includes(name))
        lines.push(
          `    logging: ${JSON.stringify({ driver: DockerClient.LOG_CONFIG.Type, options: DockerClient.LOG_CONFIG.Config })}`,
        );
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
    const mounts: Parameters<typeof ComposeServiceRules.nestedMounts>[0] = [];
    for (const name of this.services) {
      const svc = this.serviceDefs[name] ?? {};
      const say = (m: string) => problems.push(`service ${name}: ${m}`);
      for (const m of ComposeServiceRules.problems(svc, {
        written: this.writtenKeys[name],
      }))
        say(m);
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
        else
          mounts.push({
            owner: `service ${name}: bind mount`,
            source: this.inBundle(src),
            outer: true,
          });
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
    for (const name of Object.keys(networks).sort())
      if (LoadedStack.isMap(networks[name]))
        for (const m of ComposeServiceRules.networkProblems(networks[name]))
          problems.push(`network ${name}: ${m}`);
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
        else
          mounts.push({
            owner: `${kind} ${name}: file`,
            source: this.inBundle(file),
            outer: false,
          });
      }
    }
    problems.push(...ComposeServiceRules.nestedMounts(mounts));
    if (problems.length)
      throw new ComposeRefusal(
        `the compose file cannot run on Bay:\n  ${problems.join("\n  ")}`,
      );
  }

  /** A path of the bundle, relative to its root: empty for the root itself. */
  protected inBundle(path: string): string {
    return relative(this.dir, isAbsolute(path) ? path : join(this.dir, path));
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

  /**
   * The services whose file sets no `logging`, or an empty one. Docker's own
   * default keeps everything, so one error repeated by a database fills the
   * disk (#Q6413).
   */
  public unboundedLogs(): string[] {
    return this.services.filter(
      (name) => !Object.keys(this.serviceDefs[name]?.logging ?? {}).length,
    );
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
   * loopback ports, bounded logs, app services parked): services are recreated as their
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
