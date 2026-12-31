import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { afterEach, beforeEach, describe, it } from "vitest";

import { GitBackend, GitTreeDiff, LocalGitBackend } from "../src/api/index.ts";
import { GitHistory } from "./fixtures/codeRepo.ts";

/**
 * Counts the git processes started, whichever helper starts them.
 */
class CountingGit extends LocalGitBackend {
  public started = 0;

  public override async run(...args: Parameters<LocalGitBackend["run"]>) {
    this.started += 1;
    return super.run(...args);
  }

  protected override async gitBytes(args: string[]) {
    this.started += 1;
    return super.gitBytes(args);
  }
}

/**
 * The changed paths of two trees, which the diff, the commit index and the CI
 * path filters read (#Q6730).
 */
describe("GitTreeDiff", () => {
  let dir: string;
  let alepha: Alepha;
  let backend: CountingGit;
  let ref: string;
  let h: GitHistory;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "lore-tree-diff-"));
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATA_DIR: join(dir, "data") },
    }).with({ provide: GitBackend, use: CountingGit });
    backend = alepha.inject(CountingGit);
    ref = backend.refFor();
    await backend.create(ref, { defaultBranch: "main" });
    h = new GitHistory(join(dir, "work"), backend.pathOf(ref));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const tree = () => h.git("rev-parse", "HEAD^{tree}");
  const diff = (
    from: string | undefined,
    to: string | undefined,
    options?: { maxChanges?: number },
  ) => alepha.inject(GitTreeDiff).diff(ref, from, to, options);

  it("starts as many git processes for one changed folder as for a hundred", async ({
    expect,
  }) => {
    const wide = (content: string) =>
      Object.fromEntries(
        Array.from({ length: 100 }, (_, i) => [`a/${i}/deep/x.txt`, content]),
      );
    h.commit("base", { ...wide("1\n"), "a/0/y.txt": "1\n" });
    const base = tree();
    h.commit("one", { "a/0/y.txt": "2\n" });
    const one = tree();
    h.commit("all", wide("2\n"));
    const all = tree();
    h.push();

    const cost = async (from: string, to: string) => {
      const before = backend.started;
      const { changes } = await diff(from, to);
      return { changes: changes.length, git: backend.started - before };
    };
    expect(await cost(base, one)).toEqual({ changes: 1, git: 1 });
    expect(await cost(one, all)).toEqual({ changes: 100, git: 1 });
  });

  it("reads a first commit, a mode change, and a file and a folder in each other's place", async ({
    expect,
  }) => {
    h.commit("first", { "run.sh": "echo\n", swap: "file\n", "turn/x": "x\n" });
    const first = tree();
    chmodSync(join(h.work, "run.sh"), 0o755);
    h.write({ swap: null, "turn/x": null });
    rmSync(join(h.work, "turn"), { recursive: true, force: true });
    h.commit("second", { "swap/in.txt": "in\n", turn: "now a file\n" });
    const second = tree();
    h.push();

    const root = await diff(undefined, first);
    expect(root.changes.map((it) => [it.path, it.kind, it.newMode])).toEqual([
      ["run.sh", "added", "100644"],
      ["swap", "added", "100644"],
      ["turn/x", "added", "100644"],
    ]);
    const { changes } = await diff(first, second);
    expect(
      changes.map((it) => [it.path, it.kind, it.oldMode, it.newMode]),
    ).toEqual([
      ["run.sh", "modified", "100644", "100755"],
      ["swap", "deleted", "100644", undefined],
      ["swap/in.txt", "added", undefined, "100644"],
      ["turn", "added", undefined, "100644"],
      ["turn/x", "deleted", "100644", undefined],
    ]);
    // Only the mode changed: the same blob on both sides.
    expect(changes[0]!.oldBlobSha).toBe(changes[0]!.newBlobSha);
    expect(await diff(second, second)).toEqual({ changes: [], partial: false });
  });

  it("pairs a moved file, never an empty one, and keeps a submodule apart", async ({
    expect,
  }) => {
    const commit = "1".repeat(40);
    h.commit("first", {
      "old é.txt": "moved\n",
      "empty-old": "",
      "twice/a.txt": "same\n",
      "twice/b.txt": "same\n",
    });
    const first = tree();
    h.write({ "old é.txt": null, "empty-old": null, "twice/a.txt": null });
    h.write({ "twice/b.txt": null });
    h.write({ "new\té.txt": "moved\n", "empty-new": "", "z.txt": "same\n" });
    h.git("add", "-A");
    h.git("update-index", "--add", "--cacheinfo", `160000,${commit},lib`);
    h.git("commit", "--quiet", "-m", "second");
    const second = tree();
    h.push();

    const { changes } = await diff(first, second);
    expect(changes.map((it) => [it.path, it.kind, it.oldPath])).toEqual([
      ["empty-new", "added", undefined],
      ["empty-old", "deleted", undefined],
      ["lib", "added", undefined],
      ["new\té.txt", "renamed", "old é.txt"],
      ["twice/b.txt", "deleted", undefined],
      ["z.txt", "renamed", "twice/a.txt"],
    ]);
    expect(changes.find((it) => it.path === "lib")).toMatchObject({
      submodule: true,
      newBlobSha: commit,
      newMode: "160000",
    });
  });

  it("cuts at its cap and says so, and refuses a tree that is missing", async ({
    expect,
  }) => {
    h.commit("three", { "a.txt": "1\n", "b/c.txt": "2\n", "d.txt": "3\n" });
    const three = tree();
    h.push();

    const cut = await diff(undefined, three, { maxChanges: 2 });
    expect(cut.changes.map((it) => it.path)).toEqual(["a.txt", "b/c.txt"]);
    expect(cut.partial).toBe(true);
    expect((await diff(undefined, three, { maxChanges: 3 })).partial).toBe(
      false,
    );
    await expect(diff(three, "2".repeat(40))).rejects.toThrow();
  });
});
