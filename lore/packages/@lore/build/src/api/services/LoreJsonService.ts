import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { GitBackend } from "../backends/GitBackend.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { CiPipelineValidator } from "./CiPipelineValidator.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";

/**
 * How a project's code is run (#Q5851, epic #E248): `setup` (install),
 * `verify` (the check) and `cache` (workspace paths the verify check keeps
 * between runs), from `lore.json` or detected (#Q6183).
 */
export interface LoreProjectConfig {
  setup?: string;
  /**
   * One command that runs the whole check. With `verifyJobs`, theirs
   * joined, in the order their `needs` allow.
   */
  verify?: string;
  /**
   * The check as named jobs (#Q6588), when `lore.json` gives some.
   */
  verifyJobs?: LoreVerifyJobs;
  /**
   * How long the check may take: a command's time limit, or for `verifyJobs`
   * the longest chain of `needs`, each job at its own.
   */
  verifyMinutes?: number;
  cache?: string[];
  /**
   * The file each detected command was read from: a lockfile for `setup`,
   * `package.json` for `verify`. Absent for one `lore.json` names.
   */
  detected?: { setup?: string; verify?: string };
}

/**
 * One job of the check. `timeoutMinutes` is absent for the default,
 * {@link LoreJsonService.VERIFY_TIMEOUT_MINUTES}.
 */
export interface LoreVerifyJob {
  run: string;
  needs?: string[];
  timeoutMinutes?: number;
}

/**
 * The jobs by name, each after the ones it needs.
 */
export type LoreVerifyJobs = Record<string, LoreVerifyJob>;

/**
 * `lore.json`'s own keys: `false` turns a detection off.
 */
export interface LoreJsonFile {
  setup?: string | false;
  verify?: string | false | LoreVerifyJobs;
  cache?: string[];
}

/**
 * Answers how a project's code is installed and verified.
 *
 * `lore.json` says it, read from the default branch of the project's Lore
 * repository, never from the branch under test, so a job cannot rewrite its
 * own gate: a change to it takes effect once it is on the default branch.
 * Unknown keys (the CLI's `project`, `url`, `apps`) are ignored; a key of the
 * wrong type is dropped, never fatal. Verify jobs that cannot be run as
 * written are the exception: they become a check that fails and says why,
 * since dropping them would leave the default branch unprotected (#Q6588).
 *
 * What it leaves out is detected (#Q6183):
 *
 * - `setup` from the lockfile of the tree being run, one of
 *   {@link INSTALLS}. Not the default branch's: the command comes from that
 *   fixed list whatever the branch does, and a branch that moves to another
 *   package manager has to be installed with the new one.
 * - `verify` from the `verify` script of the default branch's `package.json`,
 *   so a branch cannot drop the check. It is run with the package manager of
 *   the tree being run.
 */
export class LoreJsonService {
  public static readonly PATH = "lore.json";
  public static readonly MAX_COMMAND = 4096;
  public static readonly MAX_CACHE = 20;
  /**
   * The time limit of a verify job that gives none.
   */
  public static readonly VERIFY_TIMEOUT_MINUTES = 30;
  /**
   * The time limit of a check that is one command (#Q6610): the whole gate
   * in a row, on a machine shared with other jobs. It stops a hung job, it
   * does not grade a slow one.
   */
  public static readonly VERIFY_COMMAND_TIMEOUT_MINUTES = 120;
  public static readonly MAX_TIMEOUT_MINUTES = 720;
  public static readonly PACKAGE = "package.json";

  /**
   * Each lockfile, the package manager that writes it and the install that
   * refuses to change it, the first one found winning unless
   * `packageManager` names another that is there too.
   */
  public static readonly INSTALLS: ReadonlyArray<{
    lockfile: string;
    manager: PackageManager;
    install: string;
  }> = [
    {
      lockfile: "bun.lock",
      manager: "bun",
      install: "bun install --frozen-lockfile",
    },
    {
      lockfile: "bun.lockb",
      manager: "bun",
      install: "bun install --frozen-lockfile",
    },
    {
      lockfile: "yarn.lock",
      manager: "yarn",
      install: "yarn install --immutable",
    },
    {
      lockfile: "pnpm-lock.yaml",
      manager: "pnpm",
      install: "pnpm install --frozen-lockfile",
    },
    { lockfile: "package-lock.json", manager: "npm", install: "npm ci" },
  ];

  /**
   * Yarn 1 has no `--immutable`.
   */
  public static readonly YARN_1_INSTALL = "yarn install --frozen-lockfile";

  protected readonly log = $logger();
  protected readonly backend = $inject(GitBackend);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly cache = new Map<
    number,
    { tip: string; config: LoreProjectConfig }
  >();

  /**
   * The project's configuration, or an empty one without a repository or a
   * default branch. `at` is the branch, tag or commit to run, or several, the
   * first that exists being the one; else the default branch.
   */
  public async forProject(
    projectId: number,
    at?: string | string[],
  ): Promise<LoreProjectConfig> {
    const repo = await this.repositories.findByProject(projectId);
    return repo ? await this.forRepository(repo, at) : {};
  }

  public async forRepository(
    repo: CodeRepository,
    at?: string | string[],
  ): Promise<LoreProjectConfig> {
    const tip = await this.resolve(repo, repo.defaultBranch);
    if (!tip) return {};
    let run: string | undefined;
    for (const rev of [at ?? []].flat()) {
      run ??= await this.resolve(repo, rev);
    }
    run ??= tip;
    if (run !== tip) return await this.detect(repo, tip, run);
    const hit = this.cache.get(repo.id);
    if (hit?.tip === tip) return hit.config;
    const config = await this.detect(repo, tip, tip);
    this.cache.set(repo.id, { tip, config });
    return config;
  }

  protected async resolve(
    repo: CodeRepository,
    rev: string,
  ): Promise<string | undefined> {
    return await this.backend
      .resolve(repo.backendRef, rev)
      .catch(() => undefined);
  }

  /**
   * `lore.json` at `tip`, completed by what the files say: see the class.
   */
  protected async detect(
    repo: CodeRepository,
    tip: string,
    run: string,
  ): Promise<LoreProjectConfig> {
    const { setup, verify, cache } = await this.readAt(repo, tip);
    const config: LoreProjectConfig = {
      ...(setup ? { setup } : {}),
      ...(typeof verify === "object"
        ? {
            verify: LoreJsonService.commandOf(verify),
            verifyJobs: verify,
            verifyMinutes: LoreJsonService.minutesOf(verify),
          }
        : verify
          ? {
              verify,
              verifyMinutes: LoreJsonService.VERIFY_COMMAND_TIMEOUT_MINUTES,
            }
          : {}),
      ...(cache ? { cache } : {}),
    };
    if (setup !== undefined && verify !== undefined) return config;

    const toolchain = await this.toolchainAt(repo, run);
    const detected: LoreProjectConfig["detected"] = {};
    if (setup === undefined && toolchain.install && toolchain.lockfile) {
      config.setup = toolchain.install;
      detected.setup = toolchain.lockfile;
    }
    if (verify === undefined) {
      const script = (await this.packageAt(repo, tip))?.scripts?.verify;
      if (typeof script === "string" && script.trim()) {
        config.verify = `${toolchain.manager} run verify`;
        config.verifyMinutes = LoreJsonService.VERIFY_COMMAND_TIMEOUT_MINUTES;
        detected.verify = LoreJsonService.PACKAGE;
      }
    }
    return detected.setup || detected.verify ? { ...config, detected } : config;
  }

  /**
   * The package manager a tree uses, and its install when it has a lockfile.
   * The one place that is decided: the Dependencies tab reads it too.
   */
  public async toolchainAt(
    repo: CodeRepository,
    commit: string,
  ): Promise<{ manager: PackageManager; install?: string; lockfile?: string }> {
    const entries = await this.backend
      .tree(repo.backendRef, commit, "")
      .catch(() => undefined);
    const files = new Set(
      entries?.filter((it) => it.type === "blob").map((it) => it.name),
    );
    const present = LoreJsonService.INSTALLS.filter((it) =>
      files.has(it.lockfile),
    );
    const declared = (await this.packageAt(repo, commit))?.packageManager;
    const named =
      typeof declared === "string" ? declared.split("@")[0] : undefined;
    const found = present.find((it) => it.manager === named) ?? present[0];
    if (!found) {
      const manager = LoreJsonService.INSTALLS.find(
        (it) => it.manager === named,
      )?.manager;
      return { manager: manager ?? "npm" };
    }
    const { manager, lockfile } = found;
    if (manager === "yarn" && (await this.isYarn1(repo, commit, lockfile))) {
      return { manager, lockfile, install: LoreJsonService.YARN_1_INSTALL };
    }
    return { manager, lockfile, install: found.install };
  }

  protected async isYarn1(
    repo: CodeRepository,
    commit: string,
    lockfile: string,
  ): Promise<boolean> {
    const text = await this.textAt(repo, commit, lockfile, 32 * 1024 * 1024);
    return !!text && /^# yarn lockfile v1$/m.test(text.slice(0, 500));
  }

  protected async packageAt(
    repo: CodeRepository,
    commit: string,
  ): Promise<
    { scripts?: Record<string, unknown>; packageManager?: unknown } | undefined
  > {
    const text = await this.textAt(
      repo,
      commit,
      LoreJsonService.PACKAGE,
      1024 * 1024,
    );
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  }

  protected async textAt(
    repo: CodeRepository,
    commit: string,
    path: string,
    maxBytes: number,
  ): Promise<string | undefined> {
    const blob = await this.backend
      .file(repo.backendRef, commit, path, { maxBytes })
      .catch(() => undefined);
    return blob?.kind === "ok" && !blob.binary
      ? new TextDecoder().decode(blob.bytes)
      : undefined;
  }

  /**
   * The configuration `lore.json` holds at `commit`.
   */
  public async readAt(
    repo: CodeRepository,
    commit: string,
  ): Promise<LoreJsonFile> {
    const text = await this.textAt(
      repo,
      commit,
      LoreJsonService.PATH,
      64 * 1024,
    );
    if (!text) return {};
    try {
      return LoreJsonService.parse(text);
    } catch (error) {
      this.log.warn("lore.json is not valid JSON; it is ignored", {
        repositoryId: repo.id,
        commit,
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  /**
   * Keeps the three keys Lore reads, each only with its right type.
   */
  public static parse(text: string): LoreJsonFile {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const json = raw as Record<string, unknown>;
    const command = (value: unknown): string | false | undefined => {
      if (value === false) return false;
      return typeof value === "string" &&
        value.trim() &&
        value.length <= LoreJsonService.MAX_COMMAND
        ? value.trim()
        : undefined;
    };
    const setup = command(json.setup);
    const verify =
      json.verify &&
      typeof json.verify === "object" &&
      !Array.isArray(json.verify)
        ? LoreJsonService.parseJobs(json.verify as Record<string, unknown>)
        : command(json.verify);
    const cache = Array.isArray(json.cache)
      ? json.cache
          .filter(
            (it): it is string =>
              typeof it === "string" &&
              it.trim().length > 0 &&
              it.length <= 256 &&
              !it.startsWith("/") &&
              !it.split(/[\\/]/).includes(".."),
          )
          .map((it) => it.trim())
          .slice(0, LoreJsonService.MAX_CACHE)
      : [];
    return {
      ...(setup !== undefined ? { setup } : {}),
      ...(verify !== undefined ? { verify } : {}),
      ...(cache.length ? { cache } : {}),
    };
  }

  /**
   * The verify jobs, each after the ones it needs, or a command that fails
   * with the reason when they cannot be run as written.
   */
  protected static parseJobs(
    raw: Record<string, unknown>,
  ): LoreVerifyJobs | string {
    const refuse = (reason: string) =>
      `echo '${`lore.json: ${reason}`.replaceAll("'", `'\\''`)}' >&2; exit 1`;
    const names = Object.keys(raw);
    if (names.length === 0) return refuse("verify has no job");
    if (names.length > CiPipelineValidator.MAX_JOBS_PER_PIPELINE) {
      return refuse(
        `verify has ${names.length} jobs, at most ${CiPipelineValidator.MAX_JOBS_PER_PIPELINE} are allowed`,
      );
    }

    const pending = new Map<string, LoreVerifyJob>();
    for (const name of names) {
      const label = `verify job ${JSON.stringify(name.slice(0, 80))}`;
      if (!CiPipelineValidator.JOB_KEY_PATTERN.test(name)) {
        return refuse(
          `${label} has an invalid name: use letters, digits, "-" and "_", 64 at most`,
        );
      }
      const value = raw[name];
      const { run, needs, timeoutMinutes } = (
        typeof value === "string" ? { run: value } : (value ?? {})
      ) as Record<string, unknown>;
      if (
        typeof run !== "string" ||
        !run.trim() ||
        run.length > LoreJsonService.MAX_COMMAND
      ) {
        return refuse(
          `${label} needs a command, as a string or in "run", of ${LoreJsonService.MAX_COMMAND} characters at most`,
        );
      }
      if (
        timeoutMinutes !== undefined &&
        (!Number.isInteger(timeoutMinutes) ||
          (timeoutMinutes as number) < 1 ||
          (timeoutMinutes as number) > LoreJsonService.MAX_TIMEOUT_MINUTES)
      ) {
        return refuse(
          `${label} has an invalid timeoutMinutes: a whole number from 1 to ${LoreJsonService.MAX_TIMEOUT_MINUTES}`,
        );
      }
      if (
        needs !== undefined &&
        !(
          Array.isArray(needs) &&
          needs.every((need) => typeof need === "string")
        )
      ) {
        return refuse(`${label} has an invalid needs: a list of job names`);
      }
      const unknown = (needs as string[] | undefined)?.find(
        (need) => !names.includes(need),
      );
      if (unknown !== undefined) {
        return refuse(
          `${label} needs ${JSON.stringify(unknown.slice(0, 80))}, which is not a job`,
        );
      }
      pending.set(name, {
        run: run.trim(),
        ...((needs as string[] | undefined)?.length
          ? { needs: [...new Set(needs as string[])] }
          : {}),
        ...(timeoutMinutes !== undefined
          ? { timeoutMinutes: timeoutMinutes as number }
          : {}),
      });
    }

    const jobs: LoreVerifyJobs = {};
    while (pending.size > 0) {
      const ready = [...pending].filter(([, job]) =>
        (job.needs ?? []).every((need) => !pending.has(need)),
      );
      if (ready.length === 0) {
        const stuck = [...pending.keys()].map((name) => JSON.stringify(name));
        return refuse(`verify jobs ${stuck.join(", ")} wait for each other`);
      }
      for (const [name, job] of ready) {
        jobs[name] = job;
        pending.delete(name);
      }
    }
    return jobs;
  }

  /**
   * The jobs as one command, for whoever runs the check outside Lore CI. One
   * that `&&` would take apart is grouped.
   */
  protected static commandOf(jobs: LoreVerifyJobs): string {
    return Object.values(jobs)
      .map(({ run }) =>
        /\|\||[;&\n]/.test(run.replaceAll("&&", "")) ? `(${run})` : run,
      )
      .join(" && ");
  }

  protected static minutesOf(jobs: LoreVerifyJobs): number {
    const ends = new Map<string, number>();
    for (const [name, job] of Object.entries(jobs)) {
      const start = Math.max(
        0,
        ...(job.needs ?? []).map((need) => ends.get(need) ?? 0),
      );
      ends.set(
        name,
        start + (job.timeoutMinutes ?? LoreJsonService.VERIFY_TIMEOUT_MINUTES),
      );
    }
    return Math.max(...ends.values());
  }
}

export type PackageManager = "bun" | "yarn" | "pnpm" | "npm";
