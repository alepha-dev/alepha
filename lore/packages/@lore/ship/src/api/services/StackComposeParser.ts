import { ComposeServiceRules } from "@lore/core/machine";
import { BadRequestError } from "alepha/server";
import { CORE_SCHEMA, mergeTag, load as parseYaml } from "js-yaml";

import type { StackModel } from "../schemas/stackModelSchema.ts";
import type { StackModelService } from "../schemas/stackModelServiceSchema.ts";

/**
 * Reads a `compose.yml` into the target-neutral {@link StackModel}.
 *
 * ## What it is, and what it is not
 *
 * It reads the file as written, short syntax and long syntax alike, and
 * keeps what every target needs to decide: services, app references, route
 * labels, ports, mounts, dependencies, healthchecks, backup hooks and the
 * variables the file interpolates. It interpolates nothing and never sees a
 * value: the host does that at deploy, with the sealed variables.
 *
 * It refuses only what makes the file unreadable or the `x-lore` field
 * malformed, with the service and the key, mirroring Bay's own `x-lore`
 * parser so a typo fails at upload, not on the machine. Whether a readable
 * file can RUN somewhere is {@link StackTargets}' question.
 *
 * A volume's or a network's `name:` is kept whatever its value, where Bay lets
 * through the one Compose would pick: an upload belongs to no environment
 * yet, so there is nothing here to compare it with.
 */
export class StackComposeParser {
  /**
   * The compose file names a bundle may carry, in the order Compose looks.
   */
  public static readonly COMPOSE_NAMES = [
    "compose.yaml",
    "compose.yml",
    "docker-compose.yaml",
    "docker-compose.yml",
  ];

  protected static readonly X_LORE_KEYS = [
    "app",
    "routes",
    "port",
    "runtime",
    "replicas",
    "tcp",
    "tls",
    "backup",
  ];

  /**
   * YAML 1.2 scalars plus merge keys (`<<`), as Compose reads a file. Since
   * js-yaml 5 the default schema has no merge tag.
   */
  public static readonly YAML_SCHEMA = CORE_SCHEMA.withTags(mergeTag);

  protected static readonly ROUTE_LABEL =
    /^(@|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)$/;

  /**
   * `files` lists every path the bundle carries, so a bind mount of a file
   * the bundle lacks is refused here rather than on the machine.
   */
  public parse(text: string, files: string[]): StackModel {
    let raw: unknown;
    try {
      // js-yaml rather than `yaml`: its Node build requires `process`, which a
      // Worker bundle cannot load.
      raw = parseYaml(text, { schema: StackComposeParser.YAML_SCHEMA });
    } catch (error) {
      throw new BadRequestError(
        `The compose file is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const root = this.map(raw);
    const services = this.map(root?.services);
    if (!root || !services || Object.keys(services).length === 0) {
      throw new BadRequestError("The compose file declares no services");
    }

    const problems: string[] = [];
    const bundle = new Set(files.map((f) => this.normalizePath(f)));
    const volumes = this.map(root.volumes) ?? {};
    const networks = this.map(root.networks) ?? {};
    const model: StackModel = {
      version: 1,
      services: [],
      volumes: Object.keys(volumes).sort(),
      volumesWithDriverOpts: Object.keys(volumes)
        .filter((name) => this.map(volumes[name])?.driver_opts !== undefined)
        .sort(),
      volumesWithName: this.withName(volumes),
      volumesExternal: this.external(volumes),
      networksWithName: this.withName(networks),
      networksExternal: this.external(networks),
      networkRefusals: Object.keys(networks)
        .sort()
        .flatMap((name) =>
          ComposeServiceRules.networkProblems(this.map(networks[name]) ?? {}, {
            uninterpolated: true,
          }).map((reason) => ({ name, reason })),
        ),
      hostFiles: [
        ...this.hostFiles("secret", root.secrets, bundle, problems),
        ...this.hostFiles("config", root.configs, bundle, problems),
      ],
      bundleFiles: [
        ...this.bundleFiles("secret", root.secrets),
        ...this.bundleFiles("config", root.configs),
      ],
      usesInclude: !!root.include,
      variables: this.variables(text),
    };
    const started = this.startedServices(services);
    for (const name of Object.keys(services).sort()) {
      const svc = this.map(services[name]) ?? {};
      model.services.push({
        ...this.service(name, svc, bundle, (message) =>
          problems.push(`service ${name}: ${message}`),
        ),
        bayRefusals: started.has(name)
          ? ComposeServiceRules.problems(svc, { uninterpolated: true })
          : [],
      });
    }
    if (problems.length > 0) {
      throw new BadRequestError(
        `The compose file cannot be read:\n  ${problems.join("\n  ")}`,
      );
    }
    return model;
  }

  /**
   * The services whose keys Bay judges: those it starts, and those they
   * extend, whose keys Compose merges into them. Bay names no profile, so
   * Compose leaves a service that has one out of what Bay reads.
   */
  protected startedServices(services: Record<string, unknown>): Set<string> {
    const started = new Set<string>();
    const add = (name: string) => {
      const svc = this.map(services[name]);
      if (started.has(name) || !svc) return;
      started.add(name);
      const base = this.map(svc.extends)?.service ?? svc.extends;
      if (typeof base === "string") add(base);
    };
    for (const name of Object.keys(services)) {
      const profiles = this.map(services[name])?.profiles;
      if (!Array.isArray(profiles) || profiles.length === 0) add(name);
    }
    return started;
  }

  protected service(
    name: string,
    svc: Record<string, unknown>,
    bundle: Set<string>,
    say: (message: string) => void,
  ): StackModelService {
    const lore = this.xLore(this.map(svc["x-lore"]), say);
    const ns: string[] = [];
    for (const [key, label] of [
      ["network_mode", "network"],
      ["pid", "pid"],
      ["ipc", "ipc"],
      ["userns_mode", "userns"],
    ] as const) {
      if (svc[key] === "host") {
        ns.push(label);
      }
    }
    return {
      name,
      kind: lore.app ? "app" : "service",
      app: lore.app,
      image: typeof svc.image === "string" ? svc.image : undefined,
      routes: lore.routes ?? [],
      port: lore.port,
      tcp: lore.tcp,
      tls: lore.tls,
      ports: this.ports(svc.ports),
      mounts: this.mounts(svc.volumes, bundle, say),
      dependsOn: this.dependsOn(svc.depends_on),
      healthcheck: this.healthcheck(svc.healthcheck),
      environment: this.environment(svc.environment),
      backup: lore.backup,
      runtime: lore.runtime,
      replicas: lore.replicas,
      fixedName: "container_name" in svc,
      build: "build" in svc,
      privileged: svc.privileged === true,
      hostNamespaces: ns,
      hostEnvFiles: this.hostListFiles("env_file", svc.env_file, bundle, say),
      hostLabelFiles: this.hostListFiles(
        "label_file",
        svc.label_file,
        bundle,
        say,
      ),
      extendsFile: this.map(svc.extends)?.file !== undefined,
    };
  }

  /**
   * `x-lore`, as Bay's `parseXLore` reads it: unknown keys refused, labels
   * only for routes, `runtime` only on an app.
   */
  protected xLore(
    raw: Record<string, unknown> | undefined,
    say: (message: string) => void,
  ): Pick<
    StackModelService,
    "app" | "port" | "tcp" | "tls" | "runtime" | "replicas" | "backup"
  > & {
    routes?: string[];
  } {
    const out: Pick<
      StackModelService,
      "app" | "port" | "tcp" | "tls" | "runtime" | "replicas" | "backup"
    > & {
      routes?: string[];
    } = {};
    if (!raw) {
      return out;
    }
    for (const key of Object.keys(raw).sort()) {
      const value = raw[key];
      switch (key) {
        case "app":
          if (typeof value !== "string" || !value) {
            say("x-lore.app must name the app deployed into this service");
          } else {
            out.app = value;
          }
          break;
        case "routes":
          if (!Array.isArray(value)) {
            say('x-lore.routes must be a list of labels, e.g. ["@", "auth"]');
            break;
          }
          out.routes = [];
          for (const item of value) {
            const label = typeof item === "string" ? item : "";
            if (label.includes(".")) {
              say(
                `x-lore.routes: "${label}" is a full domain; the file only names labels ("@", "auth"), full domains are set per environment`,
              );
            } else if (!StackComposeParser.ROUTE_LABEL.test(label)) {
              say(
                `x-lore.routes: "${label}" is not a label: "@" or lowercase letters, digits and hyphens`,
              );
            } else {
              out.routes.push(label);
            }
          }
          break;
        case "port":
        case "tcp":
          if (
            typeof value !== "number" ||
            !Number.isInteger(value) ||
            value < 1 ||
            value > 65535
          ) {
            say(`x-lore.${key} must be a port number`);
          } else {
            out[key] = value;
          }
          break;
        case "tls":
          if (typeof value !== "boolean") {
            say("x-lore.tls must be true or false");
          } else {
            out.tls = value;
          }
          break;
        case "runtime":
          if (typeof value !== "string" || !value || /\s/.test(value)) {
            say("x-lore.runtime must be an image reference");
          } else {
            out.runtime = value;
          }
          break;
        case "replicas":
          if (
            typeof value !== "number" ||
            !Number.isInteger(value) ||
            value < 1 ||
            value > 32
          ) {
            say("x-lore.replicas must be an integer from 1 to 32");
          } else {
            out.replicas = value;
          }
          break;
        case "backup":
          out.backup = this.backup(value, say);
          break;
        default:
          say(
            `x-lore.${key} is not a field Lore knows (${StackComposeParser.X_LORE_KEYS.join(", ")})`,
          );
      }
    }
    if (out.tls && !out.tcp) {
      say("x-lore.tls terminates TLS on x-lore.tcp: name the port there");
    }
    if (out.runtime && !out.app) {
      say("x-lore.runtime only applies to an app service (x-lore.app)");
    }
    if (out.replicas !== undefined && !out.app) {
      say(
        "x-lore.replicas only applies to an app service (x-lore.app): Compose runs this one",
      );
    }
    return out;
  }

  protected backup(
    value: unknown,
    say: (message: string) => void,
  ): StackModelService["backup"] {
    const shape =
      'give {postgres: {user, db}} or {command: "...", restore: "..."}';
    const m = this.map(value);
    if (!m || Object.keys(m).length === 0) {
      say(`x-lore.backup: ${shape}`);
      return undefined;
    }
    const pg = this.map(m.postgres);
    if (pg) {
      if (Object.keys(m).length !== 1) {
        say(`x-lore.backup: postgres takes no other key: ${shape}`);
        return undefined;
      }
      if (
        typeof pg.user !== "string" ||
        !pg.user ||
        typeof pg.db !== "string" ||
        !pg.db
      ) {
        say("x-lore.backup: postgres needs user and db");
        return undefined;
      }
      return { kind: "postgres", user: pg.user, db: pg.db };
    }
    if (typeof m.command !== "string" || !m.command) {
      say(`x-lore.backup: ${shape}`);
      return undefined;
    }
    for (const key of Object.keys(m)) {
      if (key !== "command" && key !== "restore") {
        say(`x-lore.backup: ${key} is not a backup field (command, restore)`);
        return undefined;
      }
    }
    if (
      m.restore !== undefined &&
      (typeof m.restore !== "string" || !m.restore)
    ) {
      say("x-lore.backup: restore must be a command reading the dump on stdin");
      return undefined;
    }
    return {
      kind: "command",
      command: m.command,
      restore: m.restore as string | undefined,
    };
  }

  /**
   * The container ports a service publishes, from `"8080:80"`,
   * `"127.0.0.1:8080:80/tcp"`, `"80"` or `{ target: 80 }`.
   */
  protected ports(raw: unknown): number[] {
    if (!Array.isArray(raw)) {
      return [];
    }
    const out: number[] = [];
    for (const entry of raw) {
      let target: number | undefined;
      if (typeof entry === "number") {
        target = entry;
      } else if (typeof entry === "string") {
        const last = entry.split("/")[0].split(":").pop() ?? "";
        target = Number.parseInt(last.split("-")[0], 10);
      } else {
        const m = this.map(entry);
        target =
          typeof m?.target === "number"
            ? m.target
            : typeof m?.target === "string"
              ? Number.parseInt(m.target, 10)
              : undefined;
      }
      if (target && Number.isInteger(target) && !out.includes(target)) {
        out.push(target);
      }
    }
    return out;
  }

  /**
   * Mounts, short and long syntax. A relative bind is a file of the bundle,
   * and must be one; an absolute bind is the host's; the Docker socket is
   * named apart, since every target refuses it for its own reason.
   */
  protected mounts(
    raw: unknown,
    bundle: Set<string>,
    say: (message: string) => void,
  ): StackModelService["mounts"] {
    if (!Array.isArray(raw)) {
      return [];
    }
    const out: StackModelService["mounts"] = [];
    for (const entry of raw) {
      let type: string | undefined;
      let source: string | undefined;
      let target: string | undefined;
      if (typeof entry === "string") {
        const parts = entry.split(":");
        if (parts.length === 1) {
          target = parts[0];
        } else {
          source = parts[0];
          target = parts[1];
          type = /^[./~]/.test(source) ? "bind" : "volume";
        }
      } else {
        const m = this.map(entry);
        type = typeof m?.type === "string" ? m.type : undefined;
        source = typeof m?.source === "string" ? m.source : undefined;
        target = typeof m?.target === "string" ? m.target : undefined;
      }
      if (!target) {
        continue;
      }
      if (!source || type === "tmpfs") {
        out.push({ kind: "anonymous", target });
      } else if (type === "volume") {
        out.push({ kind: "volume", source, target });
      } else if (source.endsWith("docker.sock")) {
        out.push({ kind: "socket", source, target });
      } else if (this.isOutside(source)) {
        out.push({ kind: "host", source, target });
      } else {
        const rel = this.normalizePath(source);
        if (!this.isPresent(rel, bundle)) {
          say(
            `bind mount ./${rel} is not in the bundle: add it next to the compose file`,
          );
        }
        out.push({ kind: "bundle", source: rel, target });
      }
    }
    return out;
  }

  /**
   * The env or label files read from outside the bundle or through a variable, from
   * one path, a list of paths or `{ path, required }`. One the bundle lacks is
   * refused as a bind mount is, unless it is optional.
   */
  protected hostListFiles(
    key: "env_file" | "label_file",
    raw: unknown,
    bundle: Set<string>,
    say: (message: string) => void,
  ): string[] {
    const out: string[] = [];
    for (const entry of Array.isArray(raw) ? raw : [raw]) {
      const m = this.map(entry);
      const path = typeof entry === "string" ? entry : m?.path;
      if (typeof path !== "string") {
        continue;
      }
      if (path.includes("$") || this.isOutside(path)) {
        out.push(path);
      } else if (
        m?.required !== false &&
        !this.isPresent(this.normalizePath(path), bundle)
      ) {
        say(
          `${key} ./${this.normalizePath(path)} is not in the bundle: add it next to the compose file`,
        );
      }
    }
    return out;
  }

  /**
   * The secrets or configs read from a file outside the bundle. One the
   * bundle lacks is refused as a bind mount is.
   */
  protected hostFiles(
    kind: "secret" | "config",
    raw: unknown,
    bundle: Set<string>,
    problems: string[],
  ): NonNullable<StackModel["hostFiles"]> {
    const section = this.map(raw) ?? {};
    const out: NonNullable<StackModel["hostFiles"]> = [];
    for (const name of Object.keys(section).sort()) {
      const file = this.map(section[name])?.file;
      if (typeof file !== "string") {
        continue;
      }
      if (this.isOutside(file)) {
        out.push({ kind, name, source: file });
      } else if (!this.isPresent(this.normalizePath(file), bundle)) {
        problems.push(
          `${kind} ${name}: file ./${this.normalizePath(file)} is not in the bundle: add it next to the compose file`,
        );
      }
    }
    return out;
  }

  /**
   * The secrets or configs read from a file of the bundle, which Compose
   * mounts as it does a bind mount.
   */
  protected bundleFiles(
    kind: "secret" | "config",
    raw: unknown,
  ): NonNullable<StackModel["bundleFiles"]> {
    const section = this.map(raw) ?? {};
    return Object.keys(section)
      .sort()
      .flatMap((name) => {
        const file = this.map(section[name])?.file;
        return typeof file === "string" && !this.isOutside(file)
          ? [{ kind, name, source: this.normalizePath(file) }]
          : [];
      });
  }

  protected isOutside(path: string): boolean {
    const rel = this.normalizePath(path);
    return (
      path.startsWith("/") ||
      path.startsWith("~") ||
      rel === ".." ||
      rel.startsWith("../")
    );
  }

  protected isPresent(rel: string, bundle: Set<string>): boolean {
    return (
      rel === "" ||
      bundle.has(rel) ||
      [...bundle].some((f) => f.startsWith(`${rel}/`))
    );
  }

  /**
   * The entries of a top-level section setting `name:`, external ones left
   * out: those are refused for that.
   */
  protected withName(section: Record<string, unknown>): string[] {
    return Object.keys(section)
      .filter(
        (name) =>
          this.map(section[name])?.name !== undefined &&
          !this.map(section[name])?.external,
      )
      .sort();
  }

  /**
   * The entries of a top-level section marked `external`, as `true` or as
   * the old `{ name }`.
   */
  protected external(section: Record<string, unknown>): string[] {
    return Object.keys(section)
      .filter((name) => !!this.map(section[name])?.external)
      .sort();
  }

  protected dependsOn(raw: unknown): string[] {
    if (Array.isArray(raw)) {
      return raw.filter((d): d is string => typeof d === "string").sort();
    }
    return Object.keys(this.map(raw) ?? {}).sort();
  }

  protected healthcheck(raw: unknown): boolean {
    const m = this.map(raw);
    return !!m && m.disable !== true && m.test !== undefined;
  }

  protected environment(raw: unknown): string[] {
    if (Array.isArray(raw)) {
      return raw
        .filter((e): e is string => typeof e === "string")
        .map((e) => e.split("=")[0])
        .sort();
    }
    return Object.keys(this.map(raw) ?? {}).sort();
  }

  /**
   * Every variable the text interpolates, as Compose reads them: `$$` is an
   * escaped dollar, `${X:-d}` and `${X-d}` have a default, everything else
   * is required.
   */
  protected variables(text: string): StackModel["variables"] {
    // YAML comments are not interpolated: an example in a comment is not a
    // variable the deploy must supply.
    const values = text
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    return this.interpolated(values);
  }

  /**
   * The variables each service interpolates, by service name: which one a
   * variable is for, where the model holds the file's only. Read from the
   * text of a stored revision, so a file that no longer reads names none.
   */
  public variablesByService(text: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    let root: unknown;
    try {
      root = parseYaml(text, { schema: StackComposeParser.YAML_SCHEMA });
    } catch {
      return out;
    }
    const services = this.map(this.map(root)?.services) ?? {};
    for (const [name, service] of Object.entries(services)) {
      out.set(
        name,
        this.interpolated(JSON.stringify(service) ?? "").map((v) => v.name),
      );
    }
    return out;
  }

  protected interpolated(values: string): StackModel["variables"] {
    const found = new Map<string, boolean>();
    const pattern =
      /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(:?[-?+][^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
    for (const match of values.matchAll(pattern)) {
      const name = match[1] ?? match[3];
      if (!name) {
        continue;
      }
      const modifier = match[2] ?? "";
      const required = !(
        modifier.startsWith(":-") ||
        modifier.startsWith("-") ||
        modifier.startsWith(":+") ||
        modifier.startsWith("+")
      );
      found.set(name, (found.get(name) ?? false) || required);
    }
    return [...found.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, required]) => ({ name, required }));
  }

  protected normalizePath(path: string): string {
    const parts: string[] = [];
    for (const segment of path.replace(/\\/g, "/").split("/")) {
      if (segment === "" || segment === ".") {
        continue;
      }
      if (
        segment === ".." &&
        parts.length > 0 &&
        parts[parts.length - 1] !== ".."
      ) {
        parts.pop();
      } else {
        parts.push(segment);
      }
    }
    return parts.join("/");
  }

  protected map(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  }
}
