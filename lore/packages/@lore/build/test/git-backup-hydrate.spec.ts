import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { LoreCoreApi, ProjectSecurityService } from "@lore/core/api";
import { Alepha } from "alepha";
import {
  AlephaBucket,
  FileStorageProvider,
  MemoryFileStorageProvider,
} from "alepha/bucket";
import { DateTimeProvider } from "alepha/datetime";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { afterEach, beforeEach, describe, it } from "vitest";

import { GitBackend } from "../src/api/backends/GitBackend.ts";
import { LocalGitBackend } from "../src/api/backends/LocalGitBackend.ts";
import { LoreBuildApi } from "../src/api/index.ts";
import { CodeBackupJobs } from "../src/api/jobs/CodeBackupJobs.ts";
import { GitBundleStorage } from "../src/api/services/GitBundleStorage.ts";
import { GitRepositoryService } from "../src/api/services/GitRepositoryService.ts";
import { GitHistory } from "./fixtures/codeRepo.ts";

const execFileAsync = promisify(execFile);

const runGit = async (cwd: string, args: string[]): Promise<string> => {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Backup Author",
      GIT_AUTHOR_EMAIL: "backup@example.app",
      GIT_COMMITTER_NAME: "Backup Author",
      GIT_COMMITTER_EMAIL: "backup@example.app",
    },
  });
  return stdout.trim();
};

describe("Git bundle backups and atomic auto-hydrate", () => {
  let tempRoot: string;
  let alepha: Alepha;
  let backend: LocalGitBackend;
  let bundles: GitBundleStorage;
  let backupJobs: CodeBackupJobs;
  let repoService: GitRepositoryService;
  let logs: MemoryDestinationProvider;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "lore-git-backup-"));
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "warn",
        DATABASE_URL: ":memory:",
        DATA_DIR: tempRoot,
        SERVER_PORT: 0,
      },
    })
      .with({ provide: FileStorageProvider, use: MemoryFileStorageProvider })
      .with(AlephaBucket)
      .with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      })
      .with(LoreCoreApi)
      .with(LoreBuildApi);
    await alepha.start();
    backend = alepha.inject(GitBackend) as LocalGitBackend;
    bundles = alepha.inject(GitBundleStorage);
    backupJobs = alepha.inject(CodeBackupJobs);
    repoService = alepha.inject(GitRepositoryService);
    logs = alepha.inject(MemoryDestinationProvider);
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("uploads bundles to code-backup-<backendRef>, skips unchanged refs, prunes to 7, and warns without S3_ENDPOINT", async ({
    expect,
  }) => {
    const dt = alepha.inject(DateTimeProvider);
    const projectsRepo = alepha.inject(ProjectSecurityService).projects;
    const project = await projectsRepo.create({
      title: "Backup Project",
      slug: "backup-project",
      createdBy: crypto.randomUUID(),
    });
    const repo = await repoService.create({
      projectId: project.id,
      slug: "app",
    });

    // Nine states of `main`, their commits written and pushed once: a commit
    // and a push for each started dozens of git processes, and passed the
    // test's 10 seconds on a loaded runner (#Q6215).
    const bare = backend.pathOf(repo.backendRef);
    const history = new GitHistory(join(tempRoot, "work"), bare);
    const shas = history.commits(
      Array.from({ length: 9 }, (_, i) => ({
        message: `commit ${i + 1}`,
        files: { [`file-${i + 1}.txt`]: `content-${i + 1}\n` },
      })),
    );
    history.push();
    const moveMainTo = (n: number) =>
      runGit(bare, ["update-ref", "refs/heads/main", shas[n - 1]!]);

    await moveMainTo(1);
    const first = await backupJobs.backup(repo);
    expect(first).toBeDefined();
    expect(first).toMatch(/^\d{14}-[0-9a-f]{12}\.bundle$/);

    // Unchanged refs skip writing a duplicate bundle.
    expect(await backupJobs.backup(repo)).toBeUndefined();

    // Verify S3_ENDPOINT warning was emitted.
    expect(
      logs.logs.some(
        (entry) =>
          entry.level === "WARN" &&
          String(entry.message).includes("S3_ENDPOINT is not set"),
      ),
    ).toBe(true);

    // 8 more distinct states, to verify pruning keeps only the newest 7.
    const names = [first];
    for (let i = 2; i <= 9; i++) {
      await dt.travel([2, "seconds"]);
      await moveMainTo(i);
      const uploaded = await backupJobs.backup(repo);
      expect(uploaded).toBeDefined();
      names.push(uploaded);
    }
    const stored = await bundles.list(repo.backendRef);
    expect(stored).toHaveLength(GitBundleStorage.KEEP);
    expect(stored.toSorted()).toEqual(names.slice(-GitBundleStorage.KEEP));
  });

  it("atomically auto-hydrates a missing bare repo on disk under concurrent reads", async ({
    expect,
  }) => {
    const projectsRepo = alepha.inject(ProjectSecurityService).projects;
    const project = await projectsRepo.create({
      title: "Hydrate Project",
      slug: "hydrate-project",
      createdBy: crypto.randomUUID(),
    });
    const repo = await repoService.create({
      projectId: project.id,
      slug: "service",
    });

    const work = join(tempRoot, "work-hydrate");
    await execFileAsync("git", [
      "clone",
      backend.pathOf(repo.backendRef),
      work,
    ]);
    await writeFile(join(work, "hello.txt"), "hydrated-content\n");
    await runGit(work, ["add", "hello.txt"]);
    await runGit(work, ["commit", "-m", "hydrate me"]);
    const expectedSha = await runGit(work, ["rev-parse", "HEAD"]);
    await runGit(work, ["push", "-u", "origin", "HEAD:refs/heads/main"]);

    // Back up to object storage, then wipe the bare repository on disk.
    const bundleName = await backupJobs.backup(repo);
    expect(bundleName).toBeDefined();
    await rm(backend.pathOf(repo.backendRef), { recursive: true, force: true });

    // Fire 4 concurrent reads against the missing bare repository.
    const results = await Promise.all([
      backend.resolve(repo.backendRef, "main"),
      backend.resolve(repo.backendRef, "main"),
      backend.file(repo.backendRef, expectedSha, "hello.txt"),
      backend.info(repo.backendRef),
    ]);

    expect(results[0]).toBe(expectedSha);
    expect(results[1]).toBe(expectedSha);
    expect(results[2]).toMatchObject({ kind: "ok", binary: false });
    if (results[2].kind === "ok") {
      expect(new TextDecoder().decode(results[2].bytes)).toBe(
        "hydrated-content\n",
      );
    }
    expect(results[3]?.defaultBranch).toBe("main");

    // No hydrating or bundle temp files should remain on disk.
    const rootEntries = await readdir(backend.root());
    expect(rootEntries.filter((e) => e.includes("hydrating"))).toEqual([]);
    expect(rootEntries.filter((e) => e.includes(".bundle-"))).toEqual([]);
  });

  it("sweepBackups schedules code.backup only for repos whose refs changed", async ({
    expect,
  }) => {
    const projectsRepo = alepha.inject(ProjectSecurityService).projects;
    const dirtyProject = await projectsRepo.create({
      title: "Sweep Dirty",
      slug: "sweep-dirty",
      createdBy: crypto.randomUUID(),
    });
    const cleanProject = await projectsRepo.create({
      title: "Sweep Clean",
      slug: "sweep-clean",
      createdBy: crypto.randomUUID(),
    });
    const dirtyRepo = await repoService.create({
      projectId: dirtyProject.id,
      slug: "sweep-dirty",
    });
    const cleanRepo = await repoService.create({
      projectId: cleanProject.id,
      slug: "sweep-clean",
    });

    // Push commits to both repos, back up only cleanRepo.
    for (const [slug, repo] of [
      ["dirty", dirtyRepo],
      ["clean", cleanRepo],
    ] as const) {
      const work = join(tempRoot, `work-${slug}`);
      await execFileAsync("git", [
        "clone",
        backend.pathOf(repo.backendRef),
        work,
      ]);
      await writeFile(join(work, "a.txt"), `${slug}\n`);
      await runGit(work, ["add", "a.txt"]);
      await runGit(work, ["commit", "-m", `commit ${slug}`]);
      await runGit(work, ["push", "-u", "origin", "HEAD:refs/heads/main"]);
    }
    await backupJobs.backup(cleanRepo);
    expect(await bundles.list(dirtyRepo.backendRef)).toHaveLength(0);
    expect(await bundles.list(cleanRepo.backendRef)).toHaveLength(1);

    // Run sweep handler directly; dirtyRepo gets queued and backed up, cleanRepo stays at 1.
    await backupJobs.sweepBackups.trigger();
    // Wait briefly for in-memory queue job to execute.
    const dt = alepha.inject(DateTimeProvider);
    for (let i = 0; i < 40; i++) {
      if ((await bundles.list(dirtyRepo.backendRef)).length > 0) break;
      await dt.wait(50);
    }
    expect(await bundles.list(dirtyRepo.backendRef)).toHaveLength(1);
    expect(await bundles.list(cleanRepo.backendRef)).toHaveLength(1);
  });
});
