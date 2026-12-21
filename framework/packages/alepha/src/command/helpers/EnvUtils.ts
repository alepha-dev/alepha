import { randomBytes } from "node:crypto";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

export class EnvUtils {
  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * Load environment variables from .env files into process.env.
   *
   * Variables that already exist in process.env are NOT overwritten,
   * matching the standard dotenv convention where the shell environment
   * takes precedence over .env file values.
   *
   * For EVERY file given, the `.local` sibling is also loaded and takes
   * precedence, so the default `[".env"]` reads `.env` then `.env.local`,
   * and `[".env", ".env.production"]` reads four files in that order. This
   * was always the behaviour; the doc used to describe only the default
   * case, which made the multi-file form surprising.
   */
  public async loadEnv(
    root: string,
    files: string[] = [".env"],
  ): Promise<void> {
    const vars = await this.parseEnv(root, files);
    for (const [key, value] of Object.entries(vars)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }

  /**
   * Create `.env` from `.env.example` when a project has the second and not
   * the first. Returns whether it created the file.
   *
   * `alepha init` writes a `.env` when it scaffolds a project, because some
   * variables have no usable default (`ADMIN_EMAIL`, whose absence makes the
   * admin area unreachable). But init runs once, at creation: a fresh clone
   * of an existing project never runs it, and `.env` is gitignored, so it
   * cannot travel with the repository. `alepha dev` calls this before it
   * loads the environment, so a clone's first run gets the project's own
   * local defaults instead of a manual copy step people miss.
   *
   * The project's example, not init's template: the example is each
   * project's contract, and a project may need more than the template writes.
   *
   * - An existing `.env` is never touched, whatever it holds.
   * - No other file is: `.env.local` and `.env.<mode>` stay the author's.
   * - Written 0600, like `APP_SECRET_FILE`: the example is public, but `.env`
   *   is where the real secrets get typed next.
   */
  public async ensureEnvFile(root: string): Promise<boolean> {
    const target = this.fs.join(root, ".env");
    const example = this.fs.join(root, ".env.example");

    if (await this.fs.exists(target)) {
      return false;
    }
    if (!(await this.fs.exists(example))) {
      return false;
    }

    await this.fs.writeFile(target, await this.fs.readTextFile(example), {
      mode: 0o600,
    });
    this.log.info(
      "Created .env from .env.example. It is gitignored: put your local values there.",
    );
    return true;
  }

  /**
   * Create the dev server's own environment, `node_modules/.alepha/.env`,
   * when it is missing: a generated `APP_SECRET`, so a dev server never signs
   * with the public built-in default. Returns whether it created the file.
   *
   * It lives with the dev server's other data (its SQLite database, its
   * mails, its log), not in the project's `.env`: a generated development
   * secret in a file that looks like the deployed one is the confusion
   * `alepha init` avoids. Deleting `node_modules/.alepha` (or this file)
   * gives the next `alepha dev` a new secret, so every session signed with
   * the old one ends.
   */
  public async ensureDevEnvFile(root: string): Promise<boolean> {
    const dir = this.fs.join(root, "node_modules", ".alepha");
    const target = this.fs.join(dir, ".env");
    if (await this.fs.exists(target)) {
      return false;
    }
    await this.fs.mkdir(dir, { recursive: true });
    await this.fs.writeFile(
      target,
      [
        "# Written by `alepha dev`: this dev server's own values, used where",
        "# neither the shell nor the project's .env sets one. Delete it to",
        "# get a new APP_SECRET, which signs out every session.",
        `APP_SECRET=${randomBytes(32).toString("hex")}`,
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    this.log.info(
      "Generated an APP_SECRET for this dev server in node_modules/.alepha/.env.",
    );
    return true;
  }

  /**
   * Load `node_modules/.alepha/.env` into process.env, last: a variable the
   * shell or the project's `.env` sets wins, and one they leave empty
   * (`APP_SECRET=` from `.env.example`) counts as unset, as `SecretProvider`
   * reads it.
   */
  public async loadDevEnv(root: string): Promise<void> {
    const vars = await this.parseEnv(
      this.fs.join(root, "node_modules", ".alepha"),
      [".env"],
    );
    for (const [key, value] of Object.entries(vars)) {
      if (!process.env[key]) {
        process.env[key] = value;
      }
    }
  }

  /**
   * Parse environment variables from .env files without mutating process.env.
   *
   * Returns a merged record from all files (later files override earlier ones).
   * For each file, also tries the `.local` variant (e.g. `.env.production.local`).
   */
  public async parseEnv(
    root: string,
    files: string[] = [".env"],
  ): Promise<Record<string, string>> {
    const result: Record<string, string> = {};

    for (const it of files) {
      for (const file of [it, `${it}.local`]) {
        const envPath = this.fs.join(root, file);
        try {
          const buffer = await this.fs.readTextFile(envPath);
          Object.assign(result, this.parseEnvContent(buffer));
          this.log.debug(`Parsed environment variables from ${envPath}`);
        } catch (error) {
          // Only "not there" is routine. Swallowing everything hid a real
          // EACCES / EISDIR behind a debug line, so a .env the process could
          // not read looked identical to one that did not exist.
          const code = (error as { code?: string })?.code;
          if (code && code !== "ENOENT") {
            this.log.warn(`Could not read ${envPath}: ${code}`, error);
            continue;
          }
          this.log.debug(`No ${file} file found at ${envPath}, skipping.`);
        }
      }
    }

    return result;
  }

  /**
   * Parse the body of a `.env` file.
   *
   * Follows dotenv's own grammar, because a `.env` that works with every
   * other tool has to parse the same way here. Concretely, and each of these
   * used to be wrong:
   *
   * - `export KEY=value` sets `KEY`, not a key literally named `export KEY`.
   * - `KEY=value # note` sets `value`. An unquoted value ends at the first
   *   `#`, so it can never contain one - that is dotenv's rule, not a
   *   simplification.
   * - A bare `KEY` line with no `=` is ignored rather than setting an empty
   *   string, which is the difference between "unset" and "set to nothing"
   *   and changes what `$env` schemas do with it.
   * - A quoted value may span lines.
   *
   * **One deliberate divergence.** A double-quoted value is JSON-decoded
   * first, so escapes round-trip with a `JSON.stringify`-based writer (the
   * `.env.<env>.local` overrides do exactly that). When the body is not valid
   * JSON the quotes are simply stripped, with no escape expansion - dotenv
   * would turn the `\n` of a Windows path like `"C:\new\dir"` into a
   * newline, and that path is a real thing people write.
   */
  public parseEnvContent(content: string): Record<string, string> {
    // dotenv's own line grammar. Kept verbatim so the two cannot drift:
    // optional `export`, key, `=` or `: `, then a quoted value (which may
    // span lines) or an unquoted one that stops at the first `#`.
    const line =
      /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

    const result: Record<string, string> = {};
    const normalized = content.replace(/\r\n?/g, "\n");

    let match: RegExpExecArray | null = line.exec(normalized);
    while (match !== null) {
      const value = (match[2] ?? "").trim();
      result[match[1]] = this.unquoteEnvValue(value);
      match = line.exec(normalized);
    }

    return result;
  }

  /**
   * Strip the surrounding quotes of a `.env` value, if it has a matching
   * pair. An unbalanced quote is part of the value - `FOO="` is the one
   * character, not an unterminated string.
   */
  protected unquoteEnvValue(value: string): string {
    const quote = value[0];
    const last = value.length - 1;
    if (value.length < 2 || value[last] !== quote) {
      return value;
    }

    if (quote === '"') {
      try {
        return JSON.parse(value);
      } catch {
        return value.slice(1, -1);
      }
    }

    if (quote === "'" || quote === "`") {
      return value.slice(1, -1);
    }

    return value;
  }
}
