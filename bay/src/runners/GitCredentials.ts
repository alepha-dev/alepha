import { join } from "node:path";

import { AlephaError } from "alepha";

import { AtomicFileWriter } from "../core/AtomicFileWriter.ts";
import type { JobGitHub } from "../helpers/jobSpec.ts";
import { validateGitHub } from "../helpers/jobSpec.ts";
import type { JobLog } from "./JobLog.ts";
import type { JobsUser, ProcessRunner } from "./ProcessRunner.ts";

/**
 * A job's forge credential: a short-lived installation token Lore minted
 * for the job's repository, and the bot identity its commits carry. Absent,
 * the job runs on the jobs user's own git and `gh` login.
 *
 * Present, it lives in a directory private to the job (0700, the jobs
 * user's), made and removed with it: the token file Bay rewrites on
 * renewal, a git credential helper that prints it, and a `gh` wrapper first
 * on the job's PATH. git reaches the helper through `GIT_CONFIG_*` in the
 * job's environment only (an empty helper first, which resets any other),
 * so it applies to that process tree and never to another job sharing the
 * mirror. The token is in no log, no git config and no command line.
 */
export class GitCredentials {
  public static readonly RENEW_MARGIN_MILLIS = 10 * 60_000;

  public gh?: string;
  protected expires: number;
  protected timer?: ReturnType<typeof setTimeout>;
  protected stopped = false;

  public readonly dir: string;
  protected readonly user: JobsUser;
  protected bot: JobGitHub;
  protected readonly switchUser: boolean;
  protected readonly protocol: "http:" | "https:";

  protected constructor(
    dir: string,
    user: JobsUser,
    bot: JobGitHub,
    switchUser: boolean,
    protocol: "http:" | "https:" = "https:",
  ) {
    this.dir = dir;
    this.user = user;
    this.bot = bot;
    this.switchUser = switchUser;
    this.protocol = protocol;
    this.expires = Date.parse(bot.expiresAt);
  }

  public get token(): string {
    return join(this.dir, "token");
  }

  public get helper(): string {
    return join(this.dir, "git-credential-lore");
  }

  public get bin(): string {
    return join(this.dir, "bin");
  }

  public static async prepare(
    runner: ProcessRunner,
    user: JobsUser,
    id: string,
    github: JobGitHub,
    options?: { repository?: string },
  ): Promise<GitCredentials> {
    const dir = join(runner.base(user), ".credentials", id);
    const protocol: "http:" | "https:" = options?.repository?.startsWith(
      "http://",
    )
      ? "http:"
      : "https:";
    const creds = new GitCredentials(
      dir,
      user,
      github,
      runner.switchUser,
      protocol,
    );
    await runner.asJobsUser(
      user,
      "mkdir",
      "-p",
      "-m",
      "700",
      "--",
      join(dir, ".."),
      dir,
      creds.bin,
    );
    creds.write(creds.token, github.token, 0o600);
    creds.write(
      creds.helper,
      `#!/bin/sh\n# A job's git credential helper (Bay): prints the job's token.\n[ "$1" = get ] || exit 0\nprintf 'username=%s\\npassword=%s\\n' ${GitCredentials.shellQuote(github.username ?? "x-access-token")} "$(cat ${GitCredentials.shellQuote(creds.token)})"\n`,
      0o700,
    );
    // gh is GitHub's CLI: another forge's token never reaches it.
    if (github.provider !== undefined) return creds;
    try {
      const real = runner.lookPath(user.home, "gh");
      creds.gh = join(creds.bin, "gh");
      creds.write(
        creds.gh,
        `#!/bin/sh\n# A job's gh (Bay): the job's token, never the host's login.\nGH_TOKEN="$(cat ${GitCredentials.shellQuote(creds.token)})" GH_PROMPT_DISABLED=1 exec ${GitCredentials.shellQuote(real)} "$@"\n`,
        0o700,
      );
    } catch {
      // no gh for this user: git alone takes the token
    }
    return creds;
  }

  /** What makes git use the job's helper for its forge's host: paths only. */
  public gitEnv(): Record<string, string> {
    const key = `credential.${this.protocol}//${this.bot.host ?? "github.com"}.helper`;
    return {
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: key,
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: key,
      GIT_CONFIG_VALUE_1: this.helper,
    };
  }

  public agentEnv(path: string[]): Record<string, string> {
    return {
      ...this.gitEnv(),
      GIT_AUTHOR_NAME: this.bot.botName,
      GIT_AUTHOR_EMAIL: this.bot.botEmail,
      GIT_COMMITTER_NAME: this.bot.botName,
      GIT_COMMITTER_EMAIL: this.bot.botEmail,
      GH_PROMPT_DISABLED: "1",
      ...(this.gh ? { PATH: [this.bin, ...path].join(":") } : {}),
    };
  }

  /** Rewrite the token file, atomically, with a fresh token. */
  public renew(github: JobGitHub): void {
    validateGitHub(github);
    this.write(this.token, github.token, 0o600);
    this.bot = github;
    this.expires = Date.parse(github.expiresAt);
  }

  /**
   * Renew the token ten minutes before it expires, for as long as the job
   * runs. A failed renewal is logged (never the token) and tried again a
   * minute later; the job keeps the token it has meanwhile.
   */
  public keepFresh(
    renew: () => Promise<JobGitHub>,
    log: JobLog,
    now: () => number = () =>
      Math.round(performance.timeOrigin + performance.now()),
  ): void {
    let renewed = false;
    const schedule = () => {
      if (this.stopped) return;
      let wait = Math.max(
        0,
        this.expires - GitCredentials.RENEW_MARGIN_MILLIS - now(),
      );
      if (renewed && wait < 60_000) wait = 60_000;
      this.timer = setTimeout(async () => {
        try {
          this.renew(await renew());
          renewed = true;
          log.step("GitHub token renewed");
        } catch (error) {
          if (this.stopped) return;
          log.note(
            `could not renew the job's GitHub token: ${String((error as Error).message).slice(0, 300)}`,
          );
          renewed = true;
        }
        schedule();
      }, wait);
    };
    schedule();
  }

  public async drop(runner: ProcessRunner): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await runner
      .asJobsUser(this.user, "rm", "-rf", "--", this.dir)
      .catch(() => {});
  }

  /**
   * Write a file as the jobs user's, through a temporary name created
   * exclusively without following a link, its mode and owner set on the
   * open file, then renamed over the old one.
   */
  protected write(path: string, content: string, mode: number): void {
    try {
      AtomicFileWriter.writeSync(path, content, {
        mode,
        chown:
          this.switchUser && !this.user.asSelf
            ? { uid: this.user.uid, gid: this.user.gid }
            : undefined,
      });
    } catch (error) {
      throw new AlephaError(
        `could not write the job's credential: ${(error as Error).message}`,
      );
    }
  }

  public static shellQuote(text: string): string {
    return `'${text.replaceAll("'", `'\\''`)}'`;
  }
}
