import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { Alepha } from "alepha";
import {
  AlephaBucket,
  FileStorageProvider,
  MemoryFileStorageProvider,
} from "alepha/bucket";
import { AlephaLock } from "alepha/lock";
import { afterEach, beforeEach, describe, it } from "vitest";

import { GitBackend } from "../src/api/backends/GitBackend.ts";
import { LocalGitBackend } from "../src/api/backends/LocalGitBackend.ts";
import { GitBundleStorage } from "../src/api/services/GitBundleStorage.ts";
import { GitRepoLock } from "../src/api/services/GitRepoLock.ts";

const execFileAsync = promisify(execFile);

const runGit = async (cwd: string, args: string[]): Promise<string> => {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "author@example.app",
      GIT_COMMITTER_NAME: "Test Author",
      GIT_COMMITTER_EMAIL: "author@example.app",
    },
  });
  return stdout.trim();
};

describe("LocalGitBackend", () => {
  let tempRoot: string;
  let alepha: Alepha;
  let backend: LocalGitBackend;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "lore-git-backend-"));
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATA_DIR: tempRoot },
    })
      .with(AlephaLock)
      .with({ provide: FileStorageProvider, use: MemoryFileStorageProvider })
      .with(AlephaBucket)
      .with(GitRepoLock)
      .with(GitBundleStorage)
      .with({ provide: GitBackend, use: LocalGitBackend });
    await alepha.start();
    backend = alepha.inject(GitBackend) as LocalGitBackend;
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("creates, lists, inspects, reads objects, runs gc, and deletes flat UUID bare repos", async ({
    expect,
  }) => {
    const ref = backend.refFor();
    expect(ref).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    await backend.create(ref, { defaultBranch: "main" });
    const barePath = backend.pathOf(ref);
    expect(barePath).toBe(`${tempRoot}/git/${ref}.git`);
    expect((await stat(`${barePath}/HEAD`)).isFile()).toBe(true);

    expect(await backend.list()).toEqual([ref]);
    const info = await backend.info(ref);
    expect(info?.ref).toBe(ref);
    expect(info?.defaultBranch).toBe("main");
    expect((info?.sizeBytes ?? 0) > 0).toBe(true);

    // Push two commits from a working clone into the bare repo.
    const work = join(tempRoot, "work");
    await execFileAsync("git", ["clone", barePath, work]);
    await writeFile(join(work, "README.md"), "# Hello\n");
    await runGit(work, ["add", "README.md"]);
    await runGit(work, ["commit", "-m", "initial commit"]);
    const firstSha = await runGit(work, ["rev-parse", "HEAD"]);
    await runGit(work, ["push", "-u", "origin", "HEAD:refs/heads/main"]);

    await writeFile(join(work, "README.md"), "# Hello v2\n");
    await runGit(work, ["add", "README.md"]);
    await runGit(work, ["commit", "-m", "second commit"]);
    const secondSha = await runGit(work, ["rev-parse", "HEAD"]);
    await runGit(work, ["push", "origin", "main"]);

    await runGit(work, ["checkout", "-b", "feature"]);
    await writeFile(join(work, "feat.txt"), "feature\n");
    await runGit(work, ["add", "feat.txt"]);
    await runGit(work, ["commit", "-m", "feature commit"]);
    const featureSha = await runGit(work, ["rev-parse", "HEAD"]);
    await runGit(work, ["push", "origin", "feature"]);

    expect(await backend.resolve(ref, "main")).toBe(secondSha);
    expect(await backend.resolve(ref, "feature")).toBe(featureSha);

    const commits = await backend.commits(ref, {
      from: firstSha,
      to: secondSha,
      limit: 10,
    });
    expect(commits).toEqual([{ sha: secondSha, message: "second commit" }]);

    const tree = await backend.tree(ref, secondSha, "");
    expect(tree?.map((e) => e.name)).toEqual(["README.md"]);

    const file = await backend.file(ref, secondSha, "README.md");
    expect(file.kind).toBe("ok");
    if (file.kind === "ok") {
      expect(new TextDecoder().decode(file.bytes)).toBe("# Hello v2\n");
      expect(file.binary).toBe(false);
    }

    const detail = await backend.commit(ref, secondSha);
    expect(detail?.subject).toBe("second commit");
    expect(detail?.parents).toEqual([firstSha]);

    expect(await backend.mergeBase(ref, secondSha, featureSha)).toEqual({
      kind: "ok",
      sha: secondSha,
    });
    expect(await backend.isAncestor(ref, firstSha, featureSha)).toEqual({
      kind: "ok",
      value: true,
    });

    await backend.gc(ref);
    await backend.deleteRef(ref, "refs/heads/feature", featureSha);
    expect(await backend.resolve(ref, "feature")).toBeUndefined();

    await backend.delete(ref);
    expect(await backend.info(ref)).toBeUndefined();
    expect(await backend.list()).toEqual([]);
  });

  it("answers git's own error when git exits before reading its input, and throws nothing uncaught (#Q6190)", async ({
    expect,
  }) => {
    const uncaught: unknown[] = [];
    const record = (error: unknown) => uncaught.push(error);
    process.prependListener("uncaughtException", record);
    try {
      // A git that closes its input and is still running when it is written
      // to: one that has already exited only sometimes shows the EPIPE.
      const bin = join(tempRoot, "bin");
      await mkdir(bin);
      await writeFile(
        join(bin, "git"),
        "#!/bin/sh\nexec 0<&-\nsleep 0.3\necho 'fatal: gone' >&2\nexit 128\n",
        { mode: 0o755 },
      );
      const result = await backend.run(
        ["cat-file", "--batch-check"],
        "x".repeat(8 * 1024 * 1024),
        {
          ...(process.env as Record<string, string>),
          PATH: `${bin}:${process.env.PATH}`,
        },
      );
      expect(result).toEqual({ code: 128, out: "", err: "fatal: gone\n" });
      await new Promise((resolve) => setImmediate(resolve));
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", record);
    }
  });
});
