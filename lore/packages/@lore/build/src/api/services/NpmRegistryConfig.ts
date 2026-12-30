import { CORE_SCHEMA, load as parseYaml } from "js-yaml";

/**
 * Which registry a repository installs its packages from (#E270), read from
 * `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `pnpm-workspace.yaml` and
 * `bunfig.toml`.
 *
 * It answers one question: may a package's name be sent to npm. So only
 * whether a registry is npm's own is kept, never its URL, which can carry a
 * token, and a registry it cannot read (a variable, a syntax it does not
 * know) counts as another one.
 *
 * ⚠️ The files are a repository's: each line is cut by position, never by a
 * regular expression that could go back over it.
 */
export class NpmRegistryConfig {
  public static readonly FILES = [
    ".npmrc",
    ".yarnrc",
    ".yarnrc.yml",
    "pnpm-workspace.yaml",
    "bunfig.toml",
  ] as const;

  protected static readonly NPM_HOSTS = new Set([
    "registry.npmjs.org",
    "registry.yarnpkg.com",
  ]);

  /**
   * Whether each scope, and the default registry under `""`, is npm.
   */
  protected readonly registries = new Map<string, boolean>();

  /**
   * Whether a URL is one of npm's own registry.
   */
  public static isNpm(url: string): boolean {
    try {
      return NpmRegistryConfig.NPM_HOSTS.has(new URL(url).hostname);
    } catch {
      return false;
    }
  }

  /**
   * Whether a package comes from npm, by its scope, else by the default
   * registry.
   */
  public servesFromNpm(name: string): boolean {
    const scope = name.startsWith("@") ? name.slice(1).split("/")[0] : "";
    return (
      (scope ? this.registries.get(scope) : undefined) ??
      this.registries.get("") ??
      true
    );
  }

  /**
   * Two files that disagree leave the scope with the other registry: a name
   * is only sent when nothing says it is private.
   */
  public read(file: string, text: string): void {
    const found =
      file === ".yarnrc.yml"
        ? this.readYarnBerry(text)
        : file === "pnpm-workspace.yaml"
          ? this.readPnpm(text)
          : file === "bunfig.toml"
            ? this.readBun(text)
            : this.readLines(text);
    for (const [scope, npm] of found) {
      this.registries.set(scope, npm && this.registries.get(scope) !== false);
    }
  }

  /**
   * `.npmrc` (`@scope:registry=url`) and Yarn 1's `.yarnrc`
   * (`"@scope:registry" "url"`).
   */
  protected readLines(text: string): Map<string, boolean> {
    const found = new Map<string, boolean>();
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      const key = /^"?(?:@([^:"\s]*):)?registry"?(?=[\s=])/.exec(line);
      if (!key) continue;
      const rest = line.slice(key[0].length).trim();
      found.set(
        key[1] ?? "",
        this.points(rest.startsWith("=") ? rest.slice(1).trim() : rest),
      );
    }
    return found;
  }

  protected readYarnBerry(text: string): Map<string, boolean> {
    let root: unknown;
    try {
      root = parseYaml(text, { schema: CORE_SCHEMA });
    } catch {
      return new Map([["", false]]);
    }
    const found = new Map<string, boolean>();
    const { npmRegistryServer, npmScopes } = (root ?? {}) as Record<
      string,
      unknown
    >;
    if (npmRegistryServer !== undefined) {
      found.set("", this.points(npmRegistryServer));
    }
    if (npmScopes && typeof npmScopes === "object") {
      for (const [scope, value] of Object.entries(npmScopes)) {
        const server = (value as Record<string, unknown> | null)
          ?.npmRegistryServer;
        if (server !== undefined) {
          found.set(scope.replace(/^@/, ""), this.points(server));
        }
      }
    }
    return found;
  }

  /**
   * `registry`, and `registries` in its two forms: a scope or `default` with
   * its URL, or a URL with the `scopes` it serves, a bare `@` standing for the
   * packages without one. An entry in neither form closes the default.
   */
  protected readPnpm(text: string): Map<string, boolean> {
    let root: unknown;
    try {
      root = parseYaml(text, { schema: CORE_SCHEMA });
    } catch {
      return new Map([["", false]]);
    }
    const found = new Map<string, boolean>();
    const set = (scope: string, npm: boolean) =>
      found.set(scope, npm && found.get(scope) !== false);
    const { registry, registries } = (root ?? {}) as Record<string, unknown>;
    if (registry !== undefined) set("", this.points(registry));
    if (registries === undefined || registries === null) return found;
    if (typeof registries !== "object" || Array.isArray(registries)) {
      return new Map([["", false]]);
    }
    for (const [key, value] of Object.entries(registries)) {
      if (!key.includes("://")) {
        if (key === "default") set("", this.points(value));
        else if (key.startsWith("@")) set(key.slice(1), this.points(value));
        else set("", false);
        continue;
      }
      const npm = NpmRegistryConfig.isNpm(key);
      const scopes = (value as Record<string, unknown> | null)?.scopes;
      if (scopes === undefined) continue;
      if (!Array.isArray(scopes)) {
        set("", false);
        continue;
      }
      for (const scope of scopes) {
        if (typeof scope === "string") set(scope.replace(/^@/, ""), npm);
        else set("", false);
      }
    }
    return found;
  }

  /**
   * What `bunfig.toml` says under `install`: `registry`, and each scope of
   * `scopes`, as a URL or as a table with a `url`, under a header or in one
   * dotted key. A table without a URL is another registry, and scopes written
   * in one line close the default, since they are not read.
   */
  protected readBun(text: string): Map<string, boolean> {
    const found = new Map<string, boolean>();
    let section = "";
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith("[")) {
        section = this.bare(line.slice(1).split("]")[0] ?? "");
        this.point(found, section, undefined);
        continue;
      }
      const equals = line.indexOf("=");
      if (equals < 0) continue;
      const key = this.bare(line.slice(0, equals));
      this.point(
        found,
        section ? `${section}.${key}` : key,
        line.slice(equals + 1).trim(),
      );
    }
    return found;
  }

  /**
   * One key of `bunfig.toml`, `value` being absent for a table's header.
   */
  protected point(
    found: Map<string, boolean>,
    key: string,
    value: string | undefined,
  ): void {
    if (key === "install" || key === "install.scopes") {
      if (value !== undefined) found.set("", false);
      return;
    }
    const scoped = key.startsWith("install.scopes.");
    if (!scoped && !/^install\.registry(?:\.|$)/.test(key)) return;
    const path = scoped
      ? key.slice("install.scopes.".length).replace(/^@/, "")
      : key.slice("install.registry".length);
    const field = /\.(url|token|username|password)$/.exec(path);
    const scope = field ? path.slice(0, field.index) : path;
    if (value === undefined || (field && field[1] !== "url")) {
      if (!found.has(scope)) found.set(scope, false);
      return;
    }
    const at = value.startsWith("{") ? value.search(/\burl\s{0,9}=/) : -1;
    found.set(
      scope,
      this.points(
        at < 0 ? value : value.slice(value.indexOf("=", at) + 1).trim(),
      ),
    );
  }

  /**
   * A TOML key without its quotes and spaces.
   */
  protected bare(key: string): string {
    return key.replace(/["'\s]/g, "");
  }

  /**
   * Whether a registry as a file writes it, quoted or not, is npm's.
   */
  protected points(value: unknown): boolean {
    if (typeof value !== "string") return false;
    return NpmRegistryConfig.isNpm(/^(["'])(.*?)\1/.exec(value)?.[2] ?? value);
  }
}
