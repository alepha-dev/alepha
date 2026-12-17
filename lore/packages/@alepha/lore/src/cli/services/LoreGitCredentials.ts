import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { ShellProvider } from "alepha/system";

/**
 * The `lore` CLI as git's credential helper (#Q3934, #Q5377): installs a
 * per-host helper in global git config (`credential.<origin>.helper`) so
 * `git clone` and `git push` against Lore authenticate automatically using
 * `LORE_API_KEY` or the refreshed `lore login` OAuth token.
 */
export class LoreGitCredentials {
  protected readonly shell = $inject(ShellProvider);
  protected readonly log = $logger();

  /**
   * The helper line git runs, naming the current executable.
   */
  public helperCommand(): string {
    const argv = globalThis.process?.argv ?? [];
    const node = argv[0];
    const script = argv[1];
    if (!node || !script) return "!lore git-credential";
    return `!${this.quote(node)} ${this.quote(script)} git-credential`;
  }

  /**
   * Git config key for one Lore host: `credential.<origin>.helper`.
   */
  public keyOf(hostname: string): string {
    return `credential.${new URL(hostname).origin}.helper`;
  }

  /**
   * Install the helper for a Lore host, clearing any previous helper for that
   * origin so system keychains do not cache short-lived access tokens.
   */
  public async install(hostname: string): Promise<boolean> {
    const key = this.keyOf(hostname);
    try {
      await this.shell.capture([
        "git",
        "config",
        "--global",
        "--unset-all",
        key,
      ]);
      await this.shell.run(["git", "config", "--global", "--add", key, ""]);
      await this.shell.run([
        "git",
        "config",
        "--global",
        "--add",
        key,
        this.helperCommand(),
      ]);
      return true;
    } catch (error) {
      this.log.warn(
        `Could not install the git credential helper for ${hostname}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  /**
   * Parse git's `key=value` credential description lines.
   */
  public parse(input: string): Record<string, string> {
    const fields: Record<string, string> = {};
    for (const line of input.split(/\r?\n/)) {
      const at = line.indexOf("=");
      if (at > 0) fields[line.slice(0, at)] = line.slice(at + 1);
    }
    return fields;
  }

  /**
   * Format the credential helper response for `get`.
   */
  public answer(password: string): string {
    return `username=lore\npassword=${password}\n`;
  }

  protected quote(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`;
  }
}
