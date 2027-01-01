import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { CORE_SCHEMA, load as parseYaml } from "js-yaml";

import { GitBackend } from "../backends/GitBackend.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { type Lockfile, LockfileParser } from "./LockfileParser.ts";
import { LoreJsonService, type PackageManager } from "./LoreJsonService.ts";
import { NpmRegistryConfig } from "./NpmRegistryConfig.ts";
import { VendorLockReader } from "./VendorLockReader.ts";
import { WorkspaceGlob } from "./WorkspaceGlob.ts";

/**
 * What a repository depends on at a commit (#E270): the direct packages of
 * its root and of every workspace, each with the version its lockfile
 * resolved. Reads git only: no network, no table.
 *
 * What the files hold is untrusted, so it answers a state for whatever it
 * cannot read and never throws for a file's content.
 */
export class CodeDependencyReader {
  /**
   * Parsed in one go, on the thread that serves the pages.
   */
  public static readonly MAX_LOCKFILE = 16 * 1024 * 1024;
  public static readonly MAX_FILE = 1024 * 1024;
  public static readonly MAX_MANIFESTS = 500;
  public static readonly MAX_PACKAGES = 2000;
  /**
   * What the manifests ask for, all together, found in the lockfile or not.
   */
  public static readonly MAX_WANTED = 20_000;
  /**
   * Overrides kept for one package, each with its own range.
   */
  public static readonly MAX_PINS = 50;
  /**
   * Paths looked at to match Yarn 1's workspace globs.
   */
  public static readonly MAX_PATHS = 100_000;
  public static readonly MAX_FOLDERS = 5000;

  /**
   * What npm accepts as a name, capitals included for its oldest packages.
   */
  protected static readonly NAME =
    /^(?:@[a-z0-9_~-][a-z0-9._~-]*\/)?[a-z0-9_~-][a-z0-9._~-]*$/i;

  protected readonly log = $logger();
  protected readonly backend = $inject(GitBackend);
  protected readonly toolchains = $inject(LoreJsonService);
  protected readonly lockfiles = $inject(LockfileParser);

  public static isPackageName(name: string): boolean {
    return name.length <= 214 && CodeDependencyReader.NAME.test(name);
  }

  public async read(
    repo: CodeRepository,
    commit: string,
  ): Promise<CodeDependencyReading> {
    const root = await this.manifest(repo, commit, "");
    if (!root) return { state: "no-manifest", packages: [] };

    const { manager, lockfile } = await this.toolchains.toolchainAt(
      repo,
      commit,
    );
    if (!lockfile) return { state: "no-lockfile", manager, packages: [] };
    const answer = (
      state: CodeDependencyReading["state"],
      packages: CodeDependency[] = [],
    ): CodeDependencyReading => ({ state, manager, lockfile, packages });

    if (root === "unreadable") return answer("unreadable");
    const blob = await this.backend.file(repo.backendRef, commit, lockfile, {
      maxBytes: CodeDependencyReader.MAX_LOCKFILE,
    });
    if (blob.kind === "too_large") return answer("too-large");
    if (blob.kind !== "ok" || blob.binary) return answer("unreadable");
    let locked: Lockfile;
    try {
      locked = this.lockfiles.parse(
        lockfile,
        new TextDecoder().decode(blob.bytes),
      );
    } catch {
      // Not the parser's message: it quotes the file, which may hold a token.
      this.log.debug("A lockfile could not be read", {
        repositoryId: repo.id,
        commit,
        lockfile,
      });
      return answer("unreadable");
    }

    const folders =
      locked.workspaces ?? (await this.globbed(repo, commit, root));
    // What only a vendored manifest asks for moves with its source: editing
    // one makes the next `alepha vendor sync` abort.
    const workspaces = [...new Set(["", ...folders])].filter(
      (it) => !it.startsWith(`${VendorLockReader.DIR}/`),
    );
    if (workspaces.length > CodeDependencyReader.MAX_MANIFESTS) {
      return answer("too-large");
    }

    const config = await this.configuration(repo, commit, manager, root);
    const packages = new Map<string, CodeDependency>();
    let asked = 0;
    for (const workspace of workspaces) {
      const manifest = workspace
        ? await this.manifest(repo, commit, workspace)
        : root;
      // Listed by a lockfile that is behind the tree.
      if (!manifest) continue;
      if (manifest === "unreadable") return answer("unreadable");
      const wanted = this.wanted(manifest);
      asked += wanted.size;
      if (asked > CodeDependencyReader.MAX_WANTED) return answer("too-large");
      this.collect(packages, workspace, wanted, locked, config);
      if (packages.size > CodeDependencyReader.MAX_PACKAGES) {
        return answer("too-large");
      }
    }
    return answer(
      "ok",
      [...packages.values()].sort(
        (a, b) =>
          a.name.localeCompare(b.name) ||
          a.installed.localeCompare(b.installed),
      ),
    );
  }

  /**
   * What one manifest asks for. A package in both lists is a runtime
   * dependency.
   */
  protected wanted(manifest: Manifest): Wanted {
    const wanted: Wanted = new Map();
    for (const [list, dev] of [
      [manifest.devDependencies, true],
      [manifest.dependencies, false],
    ] as const) {
      for (const [name, range] of this.entries(list)) {
        if (typeof range === "string") wanted.set(name, { range, dev });
      }
    }
    return wanted;
  }

  /**
   * Adds what one manifest asks for and the lockfile resolved.
   */
  protected collect(
    packages: Map<string, CodeDependency>,
    workspace: string,
    wanted: Wanted,
    locked: Lockfile,
    config: RepositoryConfig,
  ): void {
    for (const [name, { range: written, dev }] of wanted) {
      if (!CodeDependencyReader.isPackageName(name)) continue;
      const range = this.catalogued(name, written, config);
      if (this.isElsewhere(range)) continue;
      const pins = config.pins.get(name) ?? [];
      const found = locked.find(workspace, name, [
        range,
        ...pins.map((it) => it.value),
      ]);
      if (!found || !CodeDependencyReader.isPackageName(found.name)) continue;

      // `npm:real@^1.0.0` is an alias, `npm:^1.0.0` a plain range.
      const asked = range
        .replace(/^npm:/, "")
        .replace(/^(?:@[^/]+\/)?[^@/]+@/, "");
      const pin = pins.find(
        (it) =>
          !it.selector ||
          it.selector === asked ||
          it.value.replace(/^npm:/, "") === found.version,
      );
      const pinnedBy =
        pin?.by ??
        (LockfileParser.isVersion(asked.replace(/^[=v]+/, ""))
          ? "exact"
          : undefined);
      const key = `${found.name}@${found.version}`;
      const entry = packages.get(key) ?? {
        name: found.name,
        installed: found.version,
        registry: "npm" as const,
        usedIn: [],
      };
      if (
        !config.registries.servesFromNpm(found.name) ||
        !config.registries.servesFromNpm(name) ||
        (found.url && !NpmRegistryConfig.isNpm(found.url))
      ) {
        entry.registry = "other";
      }
      entry.usedIn.push({
        manifest: this.plain(
          workspace ? `${workspace}/package.json` : "package.json",
        ),
        range: this.plain(asked.slice(0, 200)),
        dev,
        ...(pinnedBy ? { pinnedBy } : {}),
      });
      packages.set(key, entry);
    }
  }

  /**
   * A text a database keeps: Postgres refuses a NUL and half of a surrogate
   * pair, which a file may hold and a cut may leave.
   */
  protected plain(text: string): string {
    return text.replace(/[\u0000-\u001f\u007f]/g, "").toWellFormed();
  }

  /**
   * A range npm does not serve: a workspace, a folder, a patch, a git or URL
   * source, another registry's protocol.
   */
  protected isElsewhere(range: string): boolean {
    if (range.startsWith("npm:")) return false;
    return /^[a-z+]+:/i.test(range) || range.includes("/");
  }

  /**
   * The range a `catalog:` one stands for.
   */
  protected catalogued(
    name: string,
    range: string,
    config: RepositoryConfig,
  ): string {
    if (!range.startsWith("catalog:")) return range;
    const catalog = range.slice("catalog:".length).trim() || "default";
    return config.catalogs.get(`${catalog}\n${name}`) ?? "*";
  }

  /**
   * What the repository's root says of every workspace: its registries, its
   * catalogs and what it pins.
   */
  protected async configuration(
    repo: CodeRepository,
    commit: string,
    manager: PackageManager,
    root: Manifest,
  ): Promise<RepositoryConfig> {
    const registries = new NpmRegistryConfig();
    for (const file of NpmRegistryConfig.FILES) {
      const text = await this.text(repo, commit, file);
      if (text !== undefined) registries.read(file, text);
    }
    const settings =
      manager === "pnpm" || manager === "yarn"
        ? this.yaml(
            await this.text(
              repo,
              commit,
              manager === "pnpm" ? "pnpm-workspace.yaml" : ".yarnrc.yml",
            ),
          )
        : undefined;

    const catalogs = new Map<string, string>();
    for (const source of [root, root.workspaces, settings]) {
      const { catalog, catalogs: named } = this.record(source);
      for (const [key, list] of [
        ["default", catalog] as const,
        ...this.entries(named),
      ]) {
        for (const [name, range] of this.entries(list)) {
          if (typeof range === "string") {
            catalogs.set(`${key}\n${name}`, range);
          }
        }
      }
    }

    const { overrides, resolutions, pnpm } = root;
    const pinned = {
      npm: [...this.pins("overrides", overrides)],
      bun: [
        ...this.pins("overrides", overrides),
        ...this.pins("resolutions", resolutions),
      ],
      yarn: [...this.pins("resolutions", resolutions)],
      pnpm: [
        ...this.pins("overrides", this.record(settings).overrides),
        ...this.pins("overrides", this.record(pnpm).overrides),
        ...this.pins("resolutions", resolutions),
      ],
    }[manager];
    const pins = new Map<string, Pin[]>();
    for (const pin of pinned) {
      const known = pins.get(pin.name) ?? [];
      if (known.length < CodeDependencyReader.MAX_PINS) known.push(pin);
      pins.set(pin.name, known);
    }
    return { registries, catalogs, pins };
  }

  /**
   * The overrides that hold a package wherever it is asked for: one scoped to
   * another package (`a/b`, `a>b`, npm's nested objects) holds none of the
   * repository's own.
   */
  protected *pins(by: Pin["by"], list: unknown): Generator<Pin> {
    for (const [key, raw] of this.entries(list)) {
      const value =
        typeof raw === "string" ? raw : (this.record(raw)["."] as unknown);
      const match =
        /^(?:\*\*\/)?((?:@[^/@>]+\/)?[^/@>]+)(?:@(?:npm:)?(.+))?$/.exec(key);
      // `$name` repeats the range of the repository's own dependency.
      if (typeof value !== "string" || value.startsWith("$") || !match) {
        continue;
      }
      yield {
        by,
        name: match[1]!,
        value,
        ...(match[2] ? { selector: match[2] } : {}),
      };
    }
  }

  /**
   * Yarn 1's workspaces, whose lockfile does not list them.
   */
  protected async globbed(
    repo: CodeRepository,
    commit: string,
    root: Manifest,
  ): Promise<string[]> {
    const { packages } = this.record(root.workspaces);
    const list = Array.isArray(root.workspaces) ? root.workspaces : packages;
    if (!Array.isArray(list)) return [];
    const globs = list
      .filter((it): it is string => typeof it === "string" && it.length <= 200)
      .slice(0, 50)
      .map((it) => it.replace(/^(!?)(?:\.\/)?(.*?)\/*$/, "$1$2"));
    if (globs.length === 0) return [];
    const listed = await this.backend.paths(
      repo.backendRef,
      commit,
      CodeDependencyReader.MAX_PATHS,
    );
    return (listed?.paths ?? [])
      .filter(
        (path) =>
          path.endsWith("/package.json") &&
          !/(?:^|\/)node_modules\//.test(path),
      )
      .slice(0, CodeDependencyReader.MAX_FOLDERS)
      .map((path) => path.slice(0, -"/package.json".length))
      .filter((folder) =>
        globs.reduce(
          (kept, glob) =>
            glob.startsWith("!")
              ? kept && !WorkspaceGlob.matches(glob.slice(1), folder)
              : kept || WorkspaceGlob.matches(glob, folder),
          false,
        ),
      );
  }

  protected async manifest(
    repo: CodeRepository,
    commit: string,
    workspace: string,
  ): Promise<Manifest | "unreadable" | undefined> {
    const blob = await this.backend.file(
      repo.backendRef,
      commit,
      workspace ? `${workspace}/package.json` : "package.json",
      { maxBytes: CodeDependencyReader.MAX_FILE },
    );
    if (blob.kind === "not_found") return undefined;
    if (blob.kind !== "ok" || blob.binary) return "unreadable";
    try {
      const json: unknown = JSON.parse(new TextDecoder().decode(blob.bytes));
      return json && typeof json === "object" && !Array.isArray(json)
        ? (json as Manifest)
        : "unreadable";
    } catch {
      return "unreadable";
    }
  }

  protected async text(
    repo: CodeRepository,
    commit: string,
    path: string,
  ): Promise<string | undefined> {
    const blob = await this.backend.file(repo.backendRef, commit, path, {
      maxBytes: CodeDependencyReader.MAX_FILE,
    });
    return blob.kind === "ok" && !blob.binary
      ? new TextDecoder().decode(blob.bytes)
      : undefined;
  }

  protected yaml(text: string | undefined): unknown {
    if (text === undefined) return undefined;
    try {
      return parseYaml(text, { schema: CORE_SCHEMA });
    } catch {
      return undefined;
    }
  }

  protected entries(value: unknown): Array<[string, unknown]> {
    return Object.entries(this.record(value));
  }

  protected record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }
}

export interface CodeDependencyReading {
  /**
   * `no-manifest`: no `package.json` at the root. `unreadable`: a binary or
   * malformed file. `packages` is filled for `ok` only.
   */
  state: "ok" | "no-manifest" | "no-lockfile" | "unreadable" | "too-large";
  manager?: PackageManager;
  lockfile?: string;
  packages: CodeDependency[];
}

/**
 * One package at one installed version.
 */
export interface CodeDependency {
  name: string;
  installed: string;
  /**
   * `other`: the repository installs it from a registry that is not npm's,
   * so its name is not npm's business.
   */
  registry: "npm" | "other";
  usedIn: CodeDependencyUse[];
}

export interface CodeDependencyUse {
  /**
   * The manifest's path in the repository.
   */
  manifest: string;
  range: string;
  dev: boolean;
  /**
   * What keeps the package from moving with its range.
   */
  pinnedBy?: "overrides" | "resolutions" | "exact";
}

interface Manifest {
  dependencies?: unknown;
  devDependencies?: unknown;
  overrides?: unknown;
  resolutions?: unknown;
  pnpm?: unknown;
  workspaces?: unknown;
}

/**
 * The ranges a manifest asks for, by package.
 */
type Wanted = Map<string, { range: string; dev: boolean }>;

interface Pin {
  by: "overrides" | "resolutions";
  name: string;
  value: string;
  /**
   * The range it is limited to (`name@^1`).
   */
  selector?: string;
}

interface RepositoryConfig {
  registries: NpmRegistryConfig;
  /**
   * Ranges by catalog and package, a newline between the two.
   */
  catalogs: Map<string, string>;
  /**
   * By the package each holds.
   */
  pins: Map<string, Pin[]>;
}
