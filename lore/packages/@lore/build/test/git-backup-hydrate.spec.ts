import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { LoreCoreApi, ProjectSecurityService } from "@lore/core/api";
import { Alepha } from "alepha";
import { jobExecutionEntity } from "alepha/api/jobs";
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
import { $repository } from "alepha/orm";
import { FileSystemProvider } from "alepha/system";
import { afterEach, beforeEach, describe, it } from "vitest";

import { GitBackend } from "../src/api/backends/GitBackend.ts";
import { LocalGitBackend } from "../src/api/backends/LocalGitBackend.ts";
import { LoreBuildApi } from "../src/api/index.ts";
import { CodeBackupJobs } from "../src/api/jobs/CodeBackupJobs.ts";
import { CodeBackupS3Provider } from "../src/api/providers/CodeBackupS3Provider.ts";
import { GitBundleStorage } from "../src/api/services/GitBundleStorage.ts";
import { GitDailyBundleStorage } from "../src/api/services/GitDailyBundleStorage.ts";
import { GitRepositoryService } from "../src/api/services/GitRepositoryService.ts";
import { GitHistory } from "./fixtures/codeRepo.ts";

const execFileAsync = promisify(execFile);

class JobProbe {
  readonly executions = $repository(jobExecutionEntity);
}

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
    alepha.inject(JobProbe);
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

  describe("the daily tier", () => {
    const repository = async (slug: string) => {
      const project = await alepha
        .inject(ProjectSecurityService)
        .projects.create({
          title: slug,
          slug,
          createdBy: crypto.randomUUID(),
        });
      const repo = await repoService.create({ projectId: project.id, slug });
      const bare = backend.pathOf(repo.backendRef);
      const history = new GitHistory(join(tempRoot, `work-${slug}`), bare);
      const shas = history.commits(
        Array.from({ length: 3 }, (_, i) => ({
          message: `commit ${i + 1}`,
          files: { "a.txt": `${i + 1}\n` },
        })),
      );
      history.push();
      return {
        project,
        repo,
        moveMainTo: (n: number) =>
          runGit(bare, ["update-ref", "refs/heads/main", shas[n - 1]!]),
      };
    };

    /**
     * A daily bundle written `days` ago, by its name alone: travelling there
     * would run the nightly sweep on the way.
     */
    const writtenAgo = async (
      backendRef: string,
      days: number,
      digest = "0123456789ab",
    ): Promise<string> => {
      const daily = alepha.inject(GitDailyBundleStorage);
      const at = alepha.inject(DateTimeProvider).now().subtract(days, "day");
      const name = `${at.toISOString().replace(/\D/g, "").slice(0, 14)}-${digest}.bundle`;
      await alepha
        .inject(FileStorageProvider)
        .upload(
          daily.container(backendRef),
          alepha
            .inject(FileSystemProvider)
            .createFile({ text: "bundle", name }),
          name,
        );
      return name;
    };

    it("keeps one bundle a day whatever is pushed, and drops it after 30 days", async ({
      expect,
    }) => {
      const daily = alepha.inject(GitDailyBundleStorage);
      const { repo, moveMainTo } = await repository("busy");
      await writtenAgo(repo.backendRef, 31);
      const kept = await writtenAgo(repo.backendRef, 29);

      await moveMainTo(1);
      const today = await backupJobs.backupForToday(repo);
      expect(today).toMatch(/^\d{14}-[0-9a-f]{12}\.bundle$/);
      for (const n of [2, 3]) {
        await moveMainTo(n);
        expect(await backupJobs.backupForToday(repo)).toBeUndefined();
      }
      expect(await daily.list(repo.backendRef)).toEqual([today, kept]);

      // The one written is a whole repository.
      const file = await daily.download(repo.backendRef, today!);
      const path = join(tempRoot, "restored.bundle");
      await writeFile(path, Buffer.from(await file.arrayBuffer()));
      await runGit(tempRoot, ["clone", "-q", path, "restored"]);
      expect(await readdir(join(tempRoot, "restored"))).toContain("a.txt");
    });

    it("writes a quiet repository's bundle again before the last one expires", async ({
      expect,
    }) => {
      const daily = alepha.inject(GitDailyBundleStorage);
      const { repo } = await repository("quiet");
      const digest = await bundles.digest(await backend.refs(repo.backendRef));
      await writtenAgo(repo.backendRef, 19, digest);
      expect(await backupJobs.backupForToday(repo)).toBeUndefined();

      const other = await repository("quieter");
      const same = await bundles.digest(
        await backend.refs(other.repo.backendRef),
      );
      const old = await writtenAgo(other.repo.backendRef, 20, same);
      const fresh = await backupJobs.backupForToday(other.repo);
      expect(await daily.list(other.repo.backendRef)).toEqual([fresh, old]);
    });

    it("outlives the repository until its 30 days end, and tolerates a bucket that refuses deletes", async ({
      expect,
    }) => {
      const daily = alepha.inject(GitDailyBundleStorage);
      const storage = alepha.inject(FileStorageProvider);
      const { project, repo } = await repository("deleted");
      await backupJobs.backup(repo);
      await backupJobs.backupForToday(repo);
      const expired = await writtenAgo(repo.backendRef, 31);

      expect(await repoService.deleteAll(project.id)).toBe(1);
      expect(await bundles.list(repo.backendRef)).toHaveLength(0);
      expect(await daily.list(repo.backendRef)).toHaveLength(2);

      const remove = storage.delete.bind(storage);
      storage.delete = async () => {
        throw new Error("AccessDenied: object is locked");
      };
      await expect(daily.prune(repo.backendRef)).resolves.toBeUndefined();
      expect(await daily.list(repo.backendRef)).toContain(expired);
      storage.delete = remove;

      await daily.prune(repo.backendRef);
      expect(await daily.list(repo.backendRef)).not.toContain(expired);

      // What is left goes once the last one has expired. Not travelled to:
      // 31 days of every cron job take longer than the test may.
      const [expiry] = await alepha.inject(JobProbe).executions.findMany({
        where: { jobName: { eq: backupJobs.expireDaily.name } },
      });
      expect(expiry).toMatchObject({
        status: "scheduled",
        payload: { backendRef: repo.backendRef },
      });
      const now = alepha.inject(DateTimeProvider).nowMillis();
      expect(
        Math.round((Date.parse(expiry!.scheduledAt!) - now) / 86_400_000),
      ).toBe(31);
    });

    it("goes to its own bucket and key when CODE_BACKUP_S3_* is set", async ({
      expect,
    }) => {
      const env = {
        DATABASE_URL: ":memory:",
        DATA_DIR: tempRoot,
        CODE_BACKUP_S3_ENDPOINT: "https://s3.example.test",
        CODE_BACKUP_S3_BUCKET_NAME: "bundles",
        CODE_BACKUP_S3_ACCESS_KEY_ID: "id",
        CODE_BACKUP_S3_SECRET_ACCESS_KEY: "secret",
      };
      class Probe extends GitDailyBundleStorage {
        public target = this.storage;
      }
      const memory = () =>
        Alepha.create({ env }).with({
          provide: FileStorageProvider,
          use: MemoryFileStorageProvider,
        });
      const target = memory().inject(Probe).target;
      expect(target).toBeInstanceOf(CodeBackupS3Provider);
      expect(alepha.inject(GitBundleStorage)).toBe(bundles);

      const incomplete = Alepha.create({
        env: { ...env, CODE_BACKUP_S3_SECRET_ACCESS_KEY: undefined },
      }).with({ provide: FileStorageProvider, use: MemoryFileStorageProvider });
      expect(() => incomplete.inject(Probe)).toThrow(
        /CODE_BACKUP_S3_SECRET_ACCESS_KEY/,
      );
    });
  });
});
