import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreGitCredentials } from "../services/LoreGitCredentials.ts";

/**
 * The helper line, run by a real shell and by a real git, as git runs it.
 */
describe("LoreGitCredentials helper line (#Q6630)", () => {
  class ProjectLore extends LoreGitCredentials {
    public argv: Array<string | undefined> = [];

    protected override executable() {
      return this.argv;
    }
  }

  let dir: string;
  let project: string;
  let bin: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lore-git-helper-"));
    // A quote and a space, as a folder's name may hold.
    project = join(dir, "it's a project");
    bin = join(dir, "bin");
    mkdirSync(join(project, "node_modules", ".bin"), { recursive: true });
    mkdirSync(bin);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * An executable that answers git as `who`, with its arguments and what it
   * read on stdin in the password.
   */
  const script = (path: string, who: string) => {
    writeFileSync(
      path,
      `#!/bin/sh\nread -r line\necho "username=${who}"\necho "password=$* $line"\n`,
      { mode: 0o755 },
    );
    return path;
  };

  const helper = () => {
    const credentials = Alepha.create().inject(ProjectLore);
    credentials.argv = [
      "/bin/sh",
      script(join(project, "node_modules", ".bin", "lore"), "project"),
    ];
    return credentials.helperCommand();
  };

  /**
   * What git does with a `!` helper: the line and the operation, to `sh`.
   * `PATH` holds the spec's own folder only.
   */
  const run = (line: string) =>
    execFileSync("/bin/sh", ["-c", `${line.slice(1)} get`], {
      env: { PATH: bin },
      input: "protocol=https\n",
      encoding: "utf8",
    });

  const answerOf = (who: string, args: string) =>
    `username=${who}\npassword=${args} protocol=https\n`;

  it("runs the lore that installed it while its file is there", ({
    expect,
  }) => {
    script(join(bin, "lore"), "path");
    expect(run(helper())).toBe(answerOf("project", "git-credential get"));
  });

  it("runs the lore on PATH once the project is gone", ({ expect }) => {
    const line = helper();
    script(join(bin, "lore"), "path");
    script(join(bin, "npx"), "npx");
    rmSync(project, { recursive: true });
    expect(run(line)).toBe(answerOf("path", "git-credential get"));
  });

  it("runs the lore on PATH once the runtime is gone", ({ expect }) => {
    script(join(bin, "lore"), "path");
    const credentials = Alepha.create().inject(ProjectLore);
    credentials.argv = [
      join(dir, "node-24", "node"),
      script(join(project, "node_modules", ".bin", "lore"), "project"),
    ];
    expect(run(credentials.helperCommand())).toBe(
      answerOf("path", "git-credential get"),
    );
  });

  it("runs npx @alepha/lore when no lore is left", ({ expect }) => {
    const line = helper();
    script(join(bin, "npx"), "npx");
    rmSync(project, { recursive: true });
    expect(run(line)).toBe(
      answerOf("npx", "--yes @alepha/lore git-credential get"),
    );
  });

  it("answers git itself once the project is gone", ({ expect }) => {
    const line = helper();
    script(join(bin, "lore"), "path");
    rmSync(project, { recursive: true });
    const config = join(dir, "gitconfig");
    const env = {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: dir,
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    };
    const key = Alepha.create()
      .inject(LoreGitCredentials)
      .keyOf("https://lore.test");
    for (const value of ["", line]) {
      execFileSync("git", ["config", "--global", "--add", key, value], {
        cwd: dir,
        env,
      });
    }
    const answer = execFileSync("git", ["credential", "fill"], {
      cwd: dir,
      env,
      input: "protocol=https\nhost=lore.test\n\n",
      encoding: "utf8",
    });
    expect(answer).toContain("username=path\n");
  });
});
