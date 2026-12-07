import { $hook, $inject, AlephaError } from "alepha";
import { FileSystemProvider } from "alepha/system";

/**
 * `.alepha/lore.json`: the file that links a directory to its Lore project,
 * `{ "project": "<slug>" }`.
 *
 * And to its instance, `"url": "https://lore.example.com"` (#Q4777): below
 * `LORE_URL`, above the last `lore login`. There is no default instance, so
 * a repository that names one here works for anyone who clones it, signed in
 * to whatever else.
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
 * `.alepha/` is the Alepha brand namespace, so the path is right for a user
 * who does not use Alepha Framework.
 *
 * Read once, when the CLI starts, walking up from the working directory to
 * the filesystem root, so a command run from a subdirectory finds it; the
 * nearest file wins. `--project` and `LORE_PROJECT` both come before it
 * (`LoreClientService.resolveProject`).
 */
export class LoreProjectLink {
  protected readonly fs = $inject(FileSystemProvider);

  public static readonly DIR = ".alepha";
  public static readonly FILE = "lore.json";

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
   * The instance the nearest link names, loaded at start; undefined when it
   * names none.
   */
  public linkedUrl?: string;

  protected readonly load = $hook({
    on: "start",
    handler: async () => {
      const found = await this.find(process.cwd());
      this.linked = found?.project || undefined;
      this.linkedFrom = found?.path;
      this.linkedUrl = found?.url;
    },
  });

  /**
   * The nearest `.alepha/lore.json` from `start` upwards, or undefined.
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
      const path = this.fs.join(dir, LoreProjectLink.DIR, LoreProjectLink.FILE);
      if (await this.fs.exists(path)) {
        let json: {
          project?: unknown;
          url?: unknown;
          bareQuestRefs?: unknown;
          apps?: unknown;
        };
        try {
          json = await this.fs.readJsonFile(path);
        } catch {
          break;
        }
        const project = typeof json.project === "string" ? json.project : "";
        const named =
          typeof json.url === "string" && json.url.trim()
            ? json.url.trim().replace(/\/+$/, "")
            : undefined;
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
   */
  public async write(
    dir: string,
    project: string,
    force = false,
  ): Promise<string> {
    const folder = this.fs.join(this.fs.resolve(dir), LoreProjectLink.DIR);
    const path = this.fs.join(folder, LoreProjectLink.FILE);
    const current: Record<string, unknown> = (await this.fs.exists(path))
      ? await this.fs
          .readJsonFile<Record<string, unknown>>(path)
          .catch(() => ({}))
      : {};
    if (!force) {
      if (
        typeof current.project === "string" &&
        current.project &&
        current.project !== project
      ) {
        throw new AlephaError(
          `${path} already links this directory to "${current.project}". Pass --force to link it to "${project}" instead.`,
        );
      }
    }
    await this.fs.mkdir(folder, { recursive: true });
    // Every other key is kept (`bareQuestRefs`, `apps`): relinking a
    // directory is not a reason to forget how its commits are read.
    await this.fs.writeJsonFile(path, { ...current, project });
    this.linked = project;
    this.linkedFrom = path;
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
