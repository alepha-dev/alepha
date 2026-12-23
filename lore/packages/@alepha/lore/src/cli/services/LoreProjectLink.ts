import { $hook, $inject, Alepha, AlephaError } from "alepha";
import { WorkspacePacker } from "alepha/cli";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

/**
 * `lore.json`: the file that links a directory to its Lore project,
 * `{ "project": "<slug>" }`.
 *
 * And to its instance, `"url": "https://lore.example.com"` (#Q4777): below
 * `LORE_URL`, above the last `lore login`, so a repository that names one
 * here works for anyone who clones it, signed in to whatever else.
 *
 * `project` may also be the project's own address, the URL its page has in
 * the browser (#Q5835): `{ "project": "https://lore.example.com/acme" }`
 * names the slug (the last path segment) and the instance (everything
 * before it) at once, so an instance served under a path works too. A bare
 * origin names only the instance. A `url` naming another instance than the
 * URL `project` beside it, or a URL that cannot be read (a query, a
 * fragment, an empty segment), refuses the link with a message naming the
 * file, rather than being dropped.
 *
 * One more key is read, by the artifact push only: `"bareQuestRefs": true`
 * makes a bare `#123` in a commit message count as `#Q123` when the push
 * records the quests a commit's history references (#E154). Off by default,
 * because a project that squash-merges through GitHub has `(#123)`, a pull
 * request number, in every merged subject.
 *
 * And `"apps": { "docs": ["docs", "packages/docs"] }` (#Q3868): the paths an
 * app is built from, as git pathspecs from the repository root. In a
 * repository holding several apps, the push then also records the quests
 * whose commits touched those paths, and a quest is live on a copy of that
 * app only when one did. An app that declares nothing keeps the whole
 * history.
 *
 * It is what lets a repository with no `package.json` (a pure compose
 * project) run `lore stack deploy` with no flag and no environment variable.
 * It sits in the directory itself, beside `package.json`, where a reader
 * looks for a project's configuration (#Q5772). `.alepha/lore.json`, where it
 * lived before 1.4.0, is still read in a directory that has no `lore.json`,
 * with a warning to move it (#Q5837); the fallback goes in a later major.
 *
 * Read once, when the CLI starts, walking up from the working directory to
 * the filesystem root, so a command run from a subdirectory finds it; the
 * nearest file wins. `--project` and `LORE_PROJECT` both come before it
 * (`LoreClientService.resolveProject`).
 *
 * It is an override (#Q6177): where no file names a project, the project is
 * the slugified `name` in the repository's `package.json`
 * ({@link LoreProjectLink.packaged}).
 */
export class LoreProjectLink {
  protected readonly fs = $inject(FileSystemProvider);

  protected readonly packer = $inject(WorkspacePacker);

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();

  public static readonly FILE = "lore.json";

  /**
   * Where the link lived before 1.4.0, relative to its directory: still read
   * when the directory has no `lore.json`, with a warning (#Q5837).
   */
  public static readonly LEGACY_FILE = ".alepha/lore.json";

  /**
   * The old files already warned about, so a run warns once per file.
   */
  protected readonly warned = new Set<string>();

  /**
   * The slug the nearest link names, loaded at start; undefined when there is
   * none or it cannot be read.
   */
  public linked?: string;

  /**
   * Where it was found, for a message that names the file.
   */
  public linkedFrom?: string;

  /**
   * The project `package.json` names, loaded at start when no link names
   * one. A guess: `LoreProjectResolver` says so when Lore does not know it.
   */
  public packaged?: PackagedProject;

  /**
   * The instance the nearest link names, loaded at start; undefined when it
   * names none.
   */
  public linkedUrl?: string;

  /**
   * Why the nearest link could not be read (#Q5835), loaded at start. Kept
   * rather than thrown there, so a command that needs no link (`lore login`,
   * `--help`) still runs: `LoreClientService` throws it when it reads the
   * link.
   */
  public error?: AlephaError;

  /**
   * A link file met by {@link find} that is not JSON: its project is unknown,
   * which is not the same as naming none.
   */
  protected unreadable?: string;

  protected readonly load = $hook({
    on: "start",
    handler: async () => {
      try {
        const found = await this.find(process.cwd());
        this.linked = found?.project || undefined;
        this.linkedFrom = found?.path;
        this.linkedUrl = found?.url;
        if (!this.linked && this.unreadable) {
          throw new AlephaError(
            `${this.unreadable} is not valid JSON, so the project it names is unknown.`,
          );
        }
        if (!this.linked) {
          this.packaged = await this.findPackaged(process.cwd());
        }
      } catch (error) {
        if (!(error instanceof AlephaError)) throw error;
        this.error = error;
      }
    },
  });

  /**
   * A `project` that is a URL (#Q5835), split into its instance and its
   * slug: the last path segment is the slug, everything before it, without
   * a trailing slash, the instance. A bare origin names only the instance
   * (`slug` empty). Undefined when `project` is not a URL; refused, naming
   * `path`, when it is one that cannot be read.
   */
  public static parseProjectUrl(
    project: string,
    path: string,
  ): { instance: string; slug: string } | undefined {
    if (!/^https?:\/\//i.test(project)) {
      return undefined;
    }
    const refuse = (why: string) =>
      new AlephaError(
        `${path}: "project" is not a project's address (${why}): write it as https://lore.example.com/<project>, or the project's slug.`,
      );
    let url: URL;
    try {
      url = new URL(project);
    } catch {
      throw refuse("it is not a URL");
    }
    if (url.search || project.includes("?")) {
      throw refuse("it has a query");
    }
    if (url.hash || project.includes("#")) {
      throw refuse("it has a fragment");
    }
    if (url.username || url.password) {
      throw refuse("it carries credentials");
    }
    const segments = url.pathname.replace(/\/+$/, "").split("/").slice(1);
    if (segments.length === 0) {
      return { instance: url.origin, slug: "" };
    }
    if (segments.some((it) => !it)) {
      throw refuse("it has an empty path segment");
    }
    let slug: string;
    try {
      slug = decodeURIComponent(segments.pop()!);
    } catch {
      throw refuse("its last segment is not a valid escape");
    }
    if (!slug || slug.includes("/")) {
      throw refuse("its last segment is not a slug");
    }
    const instance = [url.origin, ...segments].join("/");
    return { instance, slug };
  }

  /**
   * An instance as written in `url`, the way a URL `project` names one:
   * origin (default port dropped, host lowercased) and path, no trailing
   * slash, so the two compare as the same instance. Left as written when it
   * is not a URL.
   */
  public static instanceOf(raw: string): string {
    try {
      const url = new URL(raw);
      return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    } catch {
      return raw.replace(/\/+$/, "");
    }
  }

  /**
   * {@link find}, with a file that cannot be read as none, but a link that
   * is refused (a malformed address, two instances) still refused: a
   * command reading the link for its extras (`apps`, `bareQuestRefs`) never
   * drops a broken one silently (#Q5835).
   */
  public async findReadable(start: string): Promise<LoreLink | undefined> {
    return this.find(start).catch((error: unknown) => {
      if (error instanceof AlephaError) throw error;
      return undefined;
    });
  }

  /**
   * The nearest `lore.json` from `start` upwards, or undefined.
   *
   * `project` and `url` are each taken from the nearest file that names
   * them: a nested link naming only its project still reaches the instance a
   * parent's link names, and the other way round. The rest of the link
   * (`path`, `bareQuestRefs`, `apps`) is the nearest project's file, or the
   * instance's when no file names a project.
   */
  public async find(start: string): Promise<LoreLink | undefined> {
    let dir = this.fs.resolve(start);
    let link: LoreLink | undefined;
    let url: string | undefined;
    for (let depth = 0; depth < 64; depth++) {
      const path = await this.fileIn(dir);
      if (path) {
        let json: {
          project?: unknown;
          url?: unknown;
          bareQuestRefs?: unknown;
          apps?: unknown;
        };
        try {
          json = await this.fs.readJsonFile(path);
        } catch {
          this.unreadable = path;
          break;
        }
        const raw = typeof json.project === "string" ? json.project.trim() : "";
        const fromUrl = LoreProjectLink.parseProjectUrl(raw, path);
        const project = fromUrl ? fromUrl.slug : raw;
        const urlKey =
          typeof json.url === "string" && json.url.trim()
            ? json.url.trim().replace(/\/+$/, "")
            : undefined;
        if (
          fromUrl &&
          urlKey &&
          LoreProjectLink.instanceOf(urlKey) !== fromUrl.instance
        ) {
          throw new AlephaError(
            `${path} names two instances: "url" is ${urlKey}, "project" is on ${fromUrl.instance}. Keep one.`,
          );
        }
        const named = fromUrl?.instance ?? urlKey;
        if (project && !link?.project) {
          link = {
            project,
            path,
            bareQuestRefs: json.bareQuestRefs === true,
            apps: this.appsOf(json.apps),
          };
        } else if (named && !link) {
          link = {
            project: "",
            path,
            bareQuestRefs: json.bareQuestRefs === true,
            apps: this.appsOf(json.apps),
          };
        }
        url ??= named;
        if (link?.project && url) {
          break;
        }
      }
      const parent = this.fs.resolve(dir, "..");
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
    return link ? { ...link, url } : undefined;
  }

  /**
   * The project `package.json` names from `start`: the one at the root of
   * the git repository, since a project is a repository's and not one app's,
   * else the nearest that has a `name`.
   */
  public async findPackaged(
    start: string,
  ): Promise<PackagedProject | undefined> {
    let dir = this.fs.resolve(start);
    let nearest: PackagedProject | undefined;
    for (let depth = 0; depth < 64; depth++) {
      const own = await this.packagedIn(dir);
      nearest ??= own;
      if (await this.fs.exists(this.fs.join(dir, ".git"))) {
        return own ?? nearest;
      }
      const parent = this.fs.resolve(dir, "..");
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
    return nearest;
  }

  protected async packagedIn(
    dir: string,
  ): Promise<PackagedProject | undefined> {
    const path = this.fs.join(dir, "package.json");
    const name = await this.fs
      .readJsonFile<{ name?: unknown }>(path)
      .then((pkg) => pkg?.name)
      .catch(() => undefined);
    const project = typeof name === "string" ? this.packer.slugify(name) : "";
    return project ? { project, path } : undefined;
  }

  /**
   * The link file of `dir`: its `lore.json`, or else its deprecated
   * `.alepha/lore.json`, which warns. Undefined when it has neither.
   */
  protected async fileIn(dir: string): Promise<string | undefined> {
    const path = this.fs.join(dir, LoreProjectLink.FILE);
    const legacy = this.fs.join(dir, LoreProjectLink.LEGACY_FILE);
    if (await this.fs.exists(path)) {
      if (await this.fs.exists(legacy)) {
        this.warnOnce(
          legacy,
          `${legacy} is ignored, since ${path} exists: delete it (git rm ${LoreProjectLink.LEGACY_FILE}).`,
        );
      }
      return path;
    }
    if (await this.fs.exists(legacy)) {
      this.warnOnce(
        legacy,
        `${legacy} is deprecated: move it to ${path} (git mv ${LoreProjectLink.LEGACY_FILE} ${LoreProjectLink.FILE}).`,
      );
      return legacy;
    }
    return undefined;
  }

  /**
   * Logs a warning once per run for `key`, on stderr.
   */
  protected warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) {
      return;
    }
    this.warned.add(key);
    this.warn(message);
  }

  /**
   * Logs a warning on stderr, so `--output json` stays clean. The link is
   * read on `start`, before `CliProvider` moves the logs to stderr on
   * `ready`: this moves them first, as every command run would anyway.
   */
  protected warn(message: string): void {
    this.alepha.store.set("alepha.logger.stream", "stderr");
    this.log.warn(message);
  }

  /**
   * `"apps"`, cleaned: each app's pathspecs, trimmed, deduplicated and
   * sorted, so two spellings of one list are one list. An entry that is not
   * a list of non-empty strings is dropped, like a key nobody wrote.
   */
  protected appsOf(raw: unknown): Record<string, string[]> {
    const apps: Record<string, string[]> = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return apps;
    }
    for (const [app, value] of Object.entries(raw)) {
      if (!Array.isArray(value)) {
        continue;
      }
      const paths = [
        ...new Set(
          value
            .filter((it): it is string => typeof it === "string")
            .map((it) => it.trim())
            // A NUL or a line break cannot be part of a path Lore keeps:
            // the list travels joined by line breaks.
            .filter(
              (it) =>
                it &&
                !it.includes("\n") &&
                !it.includes("\r") &&
                !it.includes("\0"),
            ),
        ),
      ].sort();
      if (paths.length > 0) {
        apps[app.trim().toLowerCase()] = paths;
      }
    }
    return apps;
  }

  /**
   * Writes the link in `dir`, answering its path. Refused when one already
   * names another project: moving a directory to another project is a
   * decision, said with `--force`.
   *
   * It keeps the form the file uses (#Q5835): on a file whose `project` is
   * a URL, the new slug under that same instance; on a file naming a slug,
   * or an instance with `url`, the slug. A new file gets the URL form when
   * `instance` is given, the instance the project was checked on.
   *
   * Always `lore.json`. A deprecated `.alepha/lore.json` in `dir`, with no
   * `lore.json` beside it, has its keys carried over, and is left for the
   * user to delete, which the warning says (#Q5837).
   */
  public async write(
    dir: string,
    project: string,
    force = false,
    instance?: string,
  ): Promise<string> {
    const path = this.fs.join(this.fs.resolve(dir), LoreProjectLink.FILE);
    const legacy = this.fs.join(
      this.fs.resolve(dir),
      LoreProjectLink.LEGACY_FILE,
    );
    const from = (await this.fs.exists(path))
      ? path
      : (await this.fs.exists(legacy))
        ? legacy
        : undefined;
    const current: Record<string, unknown> = from
      ? await this.fs
          .readJsonFile<Record<string, unknown>>(from)
          .catch(() => ({}))
      : {};
    let raw = typeof current.project === "string" ? current.project.trim() : "";
    let fromUrl: ReturnType<typeof LoreProjectLink.parseProjectUrl>;
    try {
      fromUrl = LoreProjectLink.parseProjectUrl(raw, path);
    } catch (error) {
      // A link that cannot be read is repaired by `--force`, written anew.
      if (!force) throw error;
      raw = "";
      fromUrl = undefined;
    }
    const currentSlug = fromUrl ? fromUrl.slug : raw;
    if (!force) {
      if (currentSlug && currentSlug !== project) {
        throw new AlephaError(
          `${path} already links this directory to "${currentSlug}". Pass --force to link it to "${project}" instead.`,
        );
      }
    }
    const base = fromUrl
      ? fromUrl.instance
      : !raw && current.url === undefined && instance
        ? instance.replace(/\/+$/, "")
        : undefined;
    // Every other key is kept (`bareQuestRefs`, `apps`): relinking a
    // directory is not a reason to forget how its commits are read.
    await this.fs.writeJsonFile(path, {
      ...current,
      project: base ? `${base}/${encodeURIComponent(project)}` : project,
    });
    if (from === legacy) {
      this.warned.add(legacy);
      this.warn(
        `Carried the keys of ${legacy} over to ${path}: delete the old file (git rm ${LoreProjectLink.LEGACY_FILE}).`,
      );
    }
    this.linked = project;
    this.linkedFrom = path;
    if (base) this.linkedUrl = base;
    return path;
  }
}

export interface LoreLink {
  /**
   * Empty when the file names only an instance.
   */
  project: string;
  /**
   * The instance, without its trailing slash, when the file names one.
   */
  url?: string;
  path: string;
  bareQuestRefs: boolean;
  /**
   * App name to the git pathspecs it is built from, from the repository
   * root. Empty when the file declares none.
   */
  apps: Record<string, string[]>;
}

/**
 * A project taken from a `package.json`'s `name`.
 */
export interface PackagedProject {
  project: string;
  path: string;
}
