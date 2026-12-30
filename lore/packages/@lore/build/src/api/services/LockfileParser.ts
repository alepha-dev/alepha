import { AlephaError } from "alepha";
import { CORE_SCHEMA, load as parseYaml, loadAll } from "js-yaml";

/**
 * Reads what a lockfile resolved (#E270): `yarn.lock` (Berry and v1),
 * `bun.lock`, `pnpm-lock.yaml` and `package-lock.json` (v2 and v3), each
 * into the same {@link Lockfile}.
 *
 * The text comes from a repository, so nothing in it is trusted: packages are
 * kept in a `Map`, never as keys of an object, and a text that is not a
 * lockfile throws an `AlephaError` the caller turns into a state. ⚠️ Nor is
 * it given to a regular expression that could go back over a long line: it is
 * cut by position.
 */
export class LockfileParser {
  protected static readonly VERSION =
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

  public static isVersion(value: string): boolean {
    return value.length <= 128 && LockfileParser.VERSION.test(value);
  }

  /**
   * The name of a descriptor (`name@range`, `@scope/name@range`).
   */
  public static nameOf(descriptor: string): string {
    const at = descriptor.indexOf("@", 1);
    return at < 0 ? descriptor : descriptor.slice(0, at);
  }

  public parse(lockfile: string, text: string): Lockfile {
    switch (lockfile) {
      case "yarn.lock":
        return /^# yarn lockfile v1$/m.test(text.slice(0, 500))
          ? this.yarn1(text)
          : this.yarnBerry(text);
      case "bun.lock":
        return this.bun(text);
      case "pnpm-lock.yaml":
        return this.pnpm(text);
      case "package-lock.json":
        return this.npm(text);
      default:
        throw new AlephaError(`${lockfile} is not a lockfile Lore reads`);
    }
  }

  protected yarnBerry(text: string): Lockfile {
    const root = this.map(parseYaml(text, { schema: CORE_SCHEMA }));
    if (!root || !this.map(this.get(root, "__metadata"))) {
      throw new AlephaError("yarn.lock has no __metadata");
    }
    const entries = new YarnEntries();
    const workspaces: string[] = [];
    for (const [key, value] of Object.entries(root)) {
      const entry = this.map(value);
      const resolution = this.string(entry && this.get(entry, "resolution"));
      if (!resolution) continue;
      const at = resolution.indexOf("@", 1);
      const name = resolution.slice(0, at);
      const reference = resolution.slice(at + 1);
      if (reference.startsWith("workspace:")) {
        const path = reference.slice("workspace:".length);
        workspaces.push(path === "." ? "" : path);
      }
      const [version = "", params = ""] = reference
        .replace(/^npm:/, "")
        .split("::");
      const archive = new URLSearchParams(params).get("__archiveUrl");
      entries.add(
        key.split(", "),
        reference.startsWith("npm:") && LockfileParser.isVersion(version)
          ? {
              name,
              version,
              ...(archive ? { url: archive } : {}),
            }
          : undefined,
      );
    }
    return {
      workspaces,
      find: (_, name, ranges) =>
        entries.find(
          name,
          ranges.map((range) => (range.includes(":") ? range : `npm:${range}`)),
        ),
    };
  }

  /**
   * Yarn 1's own format: a line of patterns ending in `:`, then indented
   * `key "value"` lines. It lists no workspace.
   */
  protected yarn1(text: string): Lockfile {
    const entries = new YarnEntries();
    let patterns: string[] = [];
    let version = "";
    let url = "";
    const flush = () => {
      if (patterns.length === 0) return;
      // `alias@npm:real@^1.0.0` names the package it really installs.
      const [first = ""] = patterns;
      const alias = first.indexOf("@npm:");
      const name = LockfileParser.nameOf(
        alias < 0 ? first : first.slice(alias + "@npm:".length),
      );
      entries.add(
        patterns,
        LockfileParser.isVersion(version) && (!url || this.isRegistry(url))
          ? { name, version, ...(url ? { url } : {}) }
          : undefined,
      );
      patterns = [];
      version = "";
      url = "";
    };
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.startsWith("#")) continue;
      if (!line.startsWith(" ")) {
        flush();
        patterns = line
          .replace(/:$/, "")
          .split(", ")
          .map((it) => it.replace(/^"|"$/g, ""));
        continue;
      }
      const field = /^ {2}(version|resolved) "?([^"]*)"?$/.exec(line);
      if (field?.[1] === "version") version = field[2] ?? "";
      if (field?.[1] === "resolved") url = field[2] ?? "";
    }
    flush();
    return { find: (_, name, ranges) => entries.find(name, ranges) };
  }

  /**
   * `bun.lock` is JSON with trailing commas.
   */
  protected bun(text: string): Lockfile {
    const root = this.map(JSON.parse(this.withoutTrailingCommas(text)));
    const listed = root && this.map(this.get(root, "workspaces"));
    const packages = root && this.map(this.get(root, "packages"));
    if (!root || !listed || !packages) {
      throw new AlephaError("bun.lock has no workspaces or no packages");
    }
    const names = new Map(
      Object.entries(listed).map(([path, value]) => [
        path,
        this.string(this.get(this.map(value) ?? {}, "name")),
      ]),
    );
    return {
      workspaces: [...names.keys()],
      find: (workspace, name) => {
        const owner = names.get(workspace);
        const entry =
          (owner && this.get(packages, `${owner}/${name}`)) ||
          this.get(packages, name);
        if (!Array.isArray(entry)) return undefined;
        const [id, registry] = entry as unknown[];
        const found = this.identity(this.string(id));
        // The second item is the registry the package came from, empty for
        // the default one.
        const url = this.string(registry);
        return found && url ? { ...found, url } : found;
      },
    };
  }

  protected withoutTrailingCommas(text: string): string {
    const kept: string[] = [];
    let from = 0;
    // The last comma, while only spaces have followed it.
    let comma = -1;
    for (let i = 0; i < text.length; i++) {
      const char = text[i]!;
      if (char === '"') {
        comma = -1;
        i++;
        while (i < text.length && text[i] !== '"')
          i += text[i] === "\\" ? 2 : 1;
      } else if (char === ",") {
        comma = i;
      } else if (char === "}" || char === "]") {
        if (comma >= 0) {
          kept.push(text.slice(from, comma));
          from = comma + 1;
        }
        comma = -1;
      } else if (comma >= 0 && char.trim()) {
        comma = -1;
      }
    }
    kept.push(text.slice(from));
    return kept.join("");
  }

  /**
   * pnpm 11 may write a document of its own before the repository's, with the
   * package manager and the configuration's dependencies.
   */
  protected pnpm(text: string): Lockfile {
    const root = loadAll(text, null, { schema: CORE_SCHEMA })
      .map((it) => this.map(it))
      .findLast((it) => it && this.get(it, "lockfileVersion") !== undefined);
    if (!root) {
      throw new AlephaError("pnpm-lock.yaml has no lockfileVersion");
    }
    // Before version 9 a repository without workspaces has its dependencies
    // at the top of the file.
    const importers = this.map(this.get(root, "importers")) ?? { ".": root };
    const packages = this.map(this.get(root, "packages")) ?? {};
    const paths = new Map(
      Object.entries(importers).map(([path, value]) => [
        path === "." ? "" : path,
        this.map(value) ?? {},
      ]),
    );
    return {
      workspaces: [...paths.keys()],
      find: (workspace, name) => {
        const importer = paths.get(workspace) ?? {};
        for (const kind of ["dependencies", "devDependencies"]) {
          const entry = this.get(
            this.map(this.get(importer, kind)) ?? {},
            name,
          );
          const raw =
            this.string(entry) ??
            this.string(this.get(this.map(entry) ?? {}, "version"));
          if (!raw) continue;
          const found = this.pnpmReference(name, raw);
          if (!found) return undefined;
          const id = `${found.name}@${found.version}`;
          const resolution = this.map(
            this.get(
              this.map(
                this.get(packages, id) ?? this.get(packages, `/${id}`),
              ) ?? {},
              "resolution",
            ),
          );
          const url = this.string(
            resolution && this.get(resolution, "tarball"),
          );
          return url ? { ...found, url } : found;
        }
        return undefined;
      },
    };
  }

  /**
   * What an importer's `version` names: `1.2.3`, `name@1.2.3` for an alias,
   * `/name@1.2.3` and `/name/1.2.3` in older formats, each followed by its
   * peers, `(react@19.0.0)` or `_react@19.0.0` before version 6.
   */
  protected pnpmReference(
    name: string,
    raw: string,
  ): { name: string; version: string } | undefined {
    const text = (raw.split("(", 1)[0] ?? "").replace(/^\//, "");
    const versionOf = (value: string) => value.split("_", 1)[0] ?? "";
    if (/^\d/.test(text)) {
      const version = versionOf(text);
      return LockfileParser.isVersion(version) ? { name, version } : undefined;
    }
    const found = this.identity(text);
    if (found) return found;
    const [first = "", second = "", third = ""] = text.split("/", 3);
    const [alias, version] = first.startsWith("@")
      ? [`${first}/${second}`, versionOf(third)]
      : [first, versionOf(second)];
    return LockfileParser.isVersion(version)
      ? { name: alias, version }
      : undefined;
  }

  protected npm(text: string): Lockfile {
    const root = this.map(JSON.parse(text));
    const packages = root && this.map(this.get(root, "packages"));
    if (!packages) {
      throw new AlephaError("package-lock.json has no packages: version 1");
    }
    return {
      workspaces: Object.keys(packages).filter(
        (path) => !/(?:^|\/)node_modules(?:\/|$)/.test(path),
      ),
      find: (workspace, name) => {
        const folders = workspace ? workspace.split("/") : [];
        for (let depth = folders.length; depth >= 0; depth--) {
          const path = [...folders.slice(0, depth), "node_modules", name];
          const entry = this.map(this.get(packages, path.join("/")));
          if (!entry) continue;
          const version = this.string(this.get(entry, "version")) ?? "";
          const url = this.string(this.get(entry, "resolved"));
          if (
            this.get(entry, "link") === true ||
            !LockfileParser.isVersion(version) ||
            (url && !this.isRegistry(url))
          ) {
            return undefined;
          }
          return {
            name: this.string(this.get(entry, "name")) ?? name,
            version,
            ...(url ? { url } : {}),
          };
        }
        return undefined;
      },
    };
  }

  /**
   * Whether a package fetched from `url` came from a registry, npm's or
   * another: not from git, nor from the archive GitHub makes of a repository.
   */
  protected isRegistry(url: string): boolean {
    try {
      const { protocol, hostname } = new URL(url);
      return /^https?:$/.test(protocol) && hostname !== "codeload.github.com";
    } catch {
      return false;
    }
  }

  /**
   * `name@1.2.3`, or undefined for anything that is not a released version
   * (`name@workspace:apps/web`, `name@github:owner/repo`).
   */
  protected identity(
    id: string | undefined,
  ): { name: string; version: string } | undefined {
    const at = id?.indexOf("@", 1) ?? -1;
    if (!id || at < 1) return undefined;
    const version = id.slice(at + 1);
    return LockfileParser.isVersion(version)
      ? { name: id.slice(0, at), version }
      : undefined;
  }

  protected map(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  }

  /**
   * An own key only: a package may be called `constructor`.
   */
  protected get(map: Record<string, unknown>, key: string): unknown {
    return Object.hasOwn(map, key) ? map[key] : undefined;
  }

  protected string(value: unknown): string | undefined {
    return typeof value === "string" && value ? value : undefined;
  }
}

/**
 * A `yarn.lock`'s entries, by the descriptors (`name@range`) they answer.
 */
class YarnEntries {
  protected readonly descriptors = new Map<string, LockedPackage | undefined>();
  /**
   * A package's only entry, or `several` when it has more than one.
   */
  protected readonly byName = new Map<
    string,
    LockedPackage | "several" | undefined
  >();

  public add(descriptors: string[], locked: LockedPackage | undefined): void {
    for (const descriptor of descriptors) {
      this.descriptors.set(descriptor, locked);
      const name = LockfileParser.nameOf(descriptor);
      this.byName.set(
        name,
        this.byName.has(name) && this.byName.get(name) !== locked
          ? "several"
          : locked,
      );
    }
  }

  /**
   * The entry of the first range that has one. None has when the manifest
   * moved ahead of the lockfile: the package's only entry then stands.
   */
  public find(name: string, ranges: string[]): LockedPackage | undefined {
    for (const range of ranges) {
      const descriptor = `${name}@${range}`;
      if (this.descriptors.has(descriptor)) {
        return this.descriptors.get(descriptor);
      }
    }
    const known = this.byName.get(name);
    return known === "several" ? undefined : known;
  }
}

export interface Lockfile {
  /**
   * The folders of the repository's workspaces, the root being `""`. Absent
   * when the format does not list them (Yarn 1).
   */
  workspaces?: string[];
  /**
   * What `name` resolved to in a workspace, asked for with the first of
   * `ranges` that the lockfile knows. Undefined for what npm does not serve:
   * a workspace, a folder, a git or URL source.
   */
  find: (
    workspace: string,
    name: string,
    ranges: string[],
  ) => LockedPackage | undefined;
}

export interface LockedPackage {
  /**
   * The package really installed: an alias's target.
   */
  name: string;
  version: string;
  /**
   * Where it was fetched from, when the lockfile says so.
   */
  url?: string;
}
