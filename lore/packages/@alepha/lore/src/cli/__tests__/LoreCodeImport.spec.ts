import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { Alepha } from "alepha";
import { NodeShellProvider, ShellProvider } from "alepha/system";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreCodeImport } from "../services/LoreCodeImport.ts";

const execFileAsync = promisify(execFile);

const runGit = async (cwd: string, args: string[]): Promise<string> => {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Importer",
      GIT_AUTHOR_EMAIL: "importer@example.app",
      GIT_COMMITTER_NAME: "Importer",
      GIT_COMMITTER_EMAIL: "importer@example.app",
    },
  });
  return stdout.trim();
};

/**
 * Wraps the real `ShellProvider` to intercept `git push` calls so tests can
 * observe `--push-option=lore-import`, simulate HTTP 413 responses, and still
 * push to a real bare git repository on disk.
 */
class RecordingShellProvider extends NodeShellProvider {
  public readonly pushes: string[][] = [];
  public failWith413Count = 0;

  public override async capture(
    command: string | string[],
    options?: Parameters<ShellProvider["capture"]>[1],
  ) {
    if (
      Array.isArray(command) &&
      command[0] === "git" &&
      command[1] === "push"
    ) {
      this.pushes.push(command);
      if (this.failWith413Count > 0) {
        this.failWith413Count -= 1;
        return {
          exitCode: 1,
          stdout: "",
          stderr:
            "error: RPC failed; HTTP 413 curl 22 The requested URL returned error: 413 Payload Too Large\n",
        };
      }
      // Local bare remotes do not accept push options unless receive.advertisePushOptions is set;
      // the test bare repo enables receive.advertisePushOptions = true so real push options pass through.
    }
    return super.capture(command, options);
  }
}

describe("LoreCodeImport", () => {
  let root: string;
  let sourceDir: string;
  let remoteDir: string;
  let alepha: Alepha;
  let shell: RecordingShellProvider;
  let importer: LoreCodeImport;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "lore-code-import-"));
    sourceDir = join(root, "src");
    remoteDir = join(root, "remote.git");

    await execFileAsync("git", ["init", "--bare", remoteDir]);
    await execFileAsync("git", [
      "--git-dir",
      remoteDir,
      "config",
      "receive.advertisePushOptions",
      "true",
    ]);
    await execFileAsync("git", ["init", "-b", "main", sourceDir]);

    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with({ provide: ShellProvider, use: RecordingShellProvider })
      .with(LoreCodeImport);
    await alepha.start();
    shell = alepha.inject(ShellProvider) as RecordingShellProvider;
    importer = alepha.inject(LoreCodeImport);
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(root, { recursive: true, force: true });
  });

  const addCommit = async (name: string, bytes: number) => {
    // Write incompressible random bytes so git's packed size matches closely.
    await writeFile(join(sourceDir, name), randomBytes(bytes));
    await runGit(sourceDir, ["add", name]);
    await runGit(sourceDir, ["commit", "-m", `add ${name}`]);
  };

  it("slices pushes by byte budget, marks them with lore-import, and resumes cleanly", async ({
    expect,
  }) => {
    for (let i = 0; i < 6; i++) {
      await addCommit(`chunk-${i}.bin`, 4096);
    }

    const result = await importer.run({
      root: sourceDir,
      url: remoteDir,
      source: "main",
      branch: "main",
      sliced: true,
      maxBytes: 9_000,
    });

    expect(result.pushes).toBeGreaterThan(1);
    expect(
      shell.pushes.every((cmd) => cmd.includes("--push-option=lore-import")),
    ).toBe(true);

    const remoteHead = await runGit(remoteDir, [
      "rev-parse",
      "refs/heads/main",
    ]);
    const localHead = await runGit(sourceDir, ["rev-parse", "HEAD"]);
    expect(remoteHead).toBe(localHead);

    // Resuming when already up to date performs zero pushes.
    const before = shell.pushes.length;
    const resumed = await importer.run({
      root: sourceDir,
      url: remoteDir,
      source: "main",
      branch: "main",
      sliced: true,
      maxBytes: 9_000,
    });
    expect(resumed.pushes).toBe(0);
    expect(shell.pushes.length).toBe(before);
  });

  it("halves the byte budget on HTTP 413 and succeeds on retry", async ({
    expect,
  }) => {
    for (let i = 0; i < 4; i++) {
      await addCommit(`retry-${i}.bin`, 3000);
    }

    shell.failWith413Count = 1;
    const logs: string[] = [];

    const result = await importer.run({
      root: sourceDir,
      url: remoteDir,
      source: "main",
      branch: "main",
      sliced: true,
      maxBytes: 100_000,
      log: (line) => logs.push(line),
    });

    expect(result.pushes).toBeGreaterThanOrEqual(2);
    expect(logs.some((line) => line.includes("413"))).toBe(true);

    const remoteHead = await runGit(remoteDir, [
      "rev-parse",
      "refs/heads/main",
    ]);
    const localHead = await runGit(sourceDir, ["rev-parse", "HEAD"]);
    expect(remoteHead).toBe(localHead);
  });
});
