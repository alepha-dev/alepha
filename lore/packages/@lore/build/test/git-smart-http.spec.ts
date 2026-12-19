import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  CommitReferenceRegistry,
  type CommitReferenceInput,
  JobKeyService,
  ProjectCapabilityController,
  ProjectController,
  ProjectDeletionService,
  ProjectMergeService,
} from "@lore/core/api";
import {
  createPresetRanks,
  createTestMemberByProjectId,
} from "@lore/core/testing";
import { Alepha, RuntimeViolationRecorder, z } from "alepha";
import { AuditService } from "alepha/api/audits";
import { ApiKeyController } from "alepha/api/keys";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import {
  AlephaBucket,
  FileStorageProvider,
  MemoryFileStorageProvider,
} from "alepha/bucket";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, SecurityRuntimeRules } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  GitBackend,
  GitRepoLock,
  GitRepositoryController,
  GitRepositoryService,
  LocalGitBackend,
  LoreBuildApi,
} from "../src/api/index.ts";

const execFileAsync = promisify(execFile);
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

const runGit = async (
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string }> => {
  return execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Git Tester",
      GIT_AUTHOR_EMAIL: "tester@example.app",
      GIT_COMMITTER_NAME: "Git Tester",
      GIT_COMMITTER_EMAIL: "tester@example.app",
      ...env,
    },
  });
};

describe("git smart HTTP, push recording, deletion & merge", () => {
  let dataDir: string;
  let workDir: string;
  let alepha: Alepha;
  let baseUrl: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "lore-git-http-data-"));
    workDir = await mkdtemp(join(tmpdir(), "lore-git-http-work-"));
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: dataDir,
      },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with({ provide: FileStorageProvider, use: MemoryFileStorageProvider })
      .with(AlephaBucket)
      .with(AlephaFake)
      .with(RuntimeViolationRecorder)
      .with(LoreBuildApi);
    await alepha.start();
    baseUrl = alepha.inject(NodeHttpServerProvider).hostname;
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(dataDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  const createUserWithKey = async () => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    const user = { id: created.data.id, roles: created.data.roles };
    const key = await alepha
      .inject(ApiKeyController)
      .createApiKey.fetch({ body: { name: "git" } }, { user });
    return { user, apiKey: key.data.token };
  };

  const createProjectWithBuild = async (
    owner: { id: string; roles: string[] },
    title: string,
  ) => {
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch({ body: { title } }, { user: owner })
    ).data;
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: true },
      },
      { user: owner },
    );
    return project;
  };

  const authedUrl = (url: string, password: string): string => {
    const parsed = new URL(url);
    parsed.username = "lore";
    parsed.password = password;
    return parsed.toString();
  };

  it("enforces auth, permissions, capability gate, and MCP job key refusal", async ({
    expect,
  }) => {
    const owner = await createUserWithKey();
    const stranger = await createUserWithKey();
    const viewer = await createUserWithKey();

    const project = await createProjectWithBuild(owner.user, "Alpha Repo");
    const repo = (
      await alepha
        .inject(GitRepositoryController)
        .createGitRepository.fetch(
          { params: { projectId: project.id }, body: { slug: "app" } },
          { user: owner.user },
        )
    ).data;

    // 1. Unauthenticated -> 401 with WWW-Authenticate.
    const unauth = await fetch(
      `${baseUrl}/${project.slug}/${repo.slug}.git/info/refs?service=git-upload-pack`,
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("Basic");

    // 2. Stranger -> 404 (never reveals project existence).
    const strangerRes = await fetch(
      `${baseUrl}/${project.slug}/${repo.slug}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`lore:${stranger.apiKey}`)}`,
        },
      },
    );
    expect(strangerRes.status).toBe(404);

    // 3. Viewer -> allowed upload-pack (200), refused receive-pack (403).
    await createPresetRanks(alepha, project.id);
    await createTestMemberByProjectId(alepha, project.id, viewer.user.id, {
      rank: "viewer",
    });
    const viewerRead = await fetch(
      `${baseUrl}/${project.slug}/${repo.slug}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`lore:${viewer.apiKey}`)}`,
        },
      },
    );
    expect(viewerRead.status).toBe(200);
    const viewerWrite = await fetch(
      `${baseUrl}/${project.slug}/${repo.slug}.git/info/refs?service=git-receive-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`lore:${viewer.apiKey}`)}`,
        },
      },
    );
    expect(viewerWrite.status).toBe(403);

    // 4. MCP job key (`ak_lorejob_`) is refused (403 by JobKeyService route guard, 404 floor in GitAccessService).
    const jobKey = await alepha.inject(JobKeyService).mint(
      {
        id: crypto.randomUUID(),
        projectId: project.id,
        startedBy: owner.user.id,
        input: { timeoutSeconds: 300 },
      } as never,
      { permissions: ["code:read", "code:write"] } as never,
    );
    const jobRes = await fetch(
      `${baseUrl}/${project.slug}/${repo.slug}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`lore:${jobKey}`)}`,
        },
      },
    );
    expect([403, 404]).toContain(jobRes.status);

    // 5. Build off -> 404 on read, 400 on write.
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: false },
      },
      { user: owner.user },
    );
    const offRead = await fetch(
      `${baseUrl}/${project.slug}/${repo.slug}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`lore:${owner.apiKey}`)}`,
        },
      },
    );
    expect(offRead.status).toBe(404);
    const offWrite = await fetch(
      `${baseUrl}/${project.slug}/${repo.slug}.git/info/refs?service=git-receive-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`lore:${owner.apiKey}`)}`,
        },
      },
    );
    expect(offWrite.status).toBe(400);
  });

  it("supports real git push/clone, refuses non-ff and default branch delete, and records #Q commits + audit", async ({
    expect,
  }) => {
    const recorded: CommitReferenceInput[] = [];
    alepha.inject(CommitReferenceRegistry).register(async (input) => {
      recorded.push(input);
      const quests = input.commits
        .flatMap((c) =>
          [...c.message.matchAll(/#Q(\d+)/g)].map((m) => Number(m[1])),
        )
        .filter((v, i, a) => a.indexOf(v) === i);
      return { quests, commits: quests.length };
    });

    const owner = await createUserWithKey();
    const project = await createProjectWithBuild(owner.user, "Beta Forge");
    await alepha
      .inject(GitRepositoryController)
      .createGitRepository.fetch(
        { params: { projectId: project.id }, body: { slug: "core" } },
        { user: owner.user },
      );

    const remoteUrl = authedUrl(
      `${baseUrl}/${project.slug}/core.git`,
      owner.apiKey,
    );
    const local = join(workDir, "local");
    await runGit(workDir, ["init", "-b", "main", local]);
    await writeFile(join(local, "README.md"), "first\n");
    await runGit(local, ["add", "README.md"]);
    await runGit(local, ["commit", "-m", "initial import"]);
    await runGit(local, ["remote", "add", "origin", remoteUrl]);

    // First push (branch creation) succeeds; creates main without linking history.
    await runGit(local, ["push", "-u", "origin", "main"]);
    expect(recorded.flatMap((r) => r.commits)).toHaveLength(0);

    // Second push references #Q42 -> recorded via CommitReferenceRegistry.
    await writeFile(join(local, "README.md"), "second\n");
    await runGit(local, ["add", "README.md"]);
    await runGit(local, ["commit", "-m", "feat: wire smart http #Q42"]);
    const secondSha = (
      await runGit(local, ["rev-parse", "HEAD"])
    ).stdout.trim();
    await runGit(local, ["push", "origin", "main"]);

    expect(
      recorded.some((r) => r.commits.some((c) => c.sha === secondSha)),
    ).toBe(true);
    const match = recorded.find((r) =>
      r.commits.some((c) => c.sha === secondSha),
    )!;
    expect(match.projectId).toBe(project.id);
    expect(match.repo).toBe(`${project.slug}/core`);

    // Audit row recorded for code:push.
    const audits = (
      await alepha.inject(AuditService).find({ type: "code", action: "push" })
    ).content;
    expect(audits.length).toBeGreaterThanOrEqual(1);

    // Clone into a fresh directory and verify contents.
    const cloned = join(workDir, "cloned");
    await runGit(workDir, ["clone", remoteUrl, cloned]);
    expect((await runGit(cloned, ["rev-parse", "HEAD"])).stdout.trim()).toBe(
      secondSha,
    );

    // Push marked with --push-option=lore-import skips commit linking.
    await writeFile(join(local, "import.txt"), "imported\n");
    await runGit(local, ["add", "import.txt"]);
    await runGit(local, ["commit", "-m", "imported commit #Q99"]);
    const importedSha = (
      await runGit(local, ["rev-parse", "HEAD"])
    ).stdout.trim();
    await runGit(local, [
      "push",
      "--push-option=lore-import",
      "origin",
      "main",
    ]);
    expect(
      recorded.some((r) => r.commits.some((c) => c.sha === importedSha)),
    ).toBe(false);

    // Refuses deleting the default branch.
    await expect(runGit(local, ["push", "origin", ":main"])).rejects.toThrow();

    // Refuses non-fast-forward push to the default branch.
    await runGit(local, ["reset", "--hard", "HEAD~1"]);
    await writeFile(join(local, "diverged.txt"), "diverged\n");
    await runGit(local, ["add", "diverged.txt"]);
    await runGit(local, ["commit", "-m", "diverged commit"]);
    await expect(
      runGit(local, ["push", "--force", "origin", "main"]),
    ).rejects.toThrow();

    // Allows force-pushing a non-default feature branch.
    await runGit(local, ["checkout", "-b", "feat"]);
    await runGit(local, ["push", "origin", "feat"]);
    await writeFile(join(local, "diverged.txt"), "amended\n");
    await runGit(local, ["add", "diverged.txt"]);
    await runGit(local, ["commit", "--amend", "-m", "amended feature"]);
    await runGit(local, ["push", "--force", "origin", "feat"]);
  });

  it("handles BuildProjectMerge (moves rows, keeps bare repo path, refuses slug collision) and BuildProjectDeletion", async ({
    expect,
  }) => {
    const owner = await createUserWithKey();
    const source = await createProjectWithBuild(owner.user, "Source Proj");
    const target = await createProjectWithBuild(owner.user, "Target Proj");
    const repoService = alepha.inject(GitRepositoryService);
    const backend = alepha.inject(GitBackend) as LocalGitBackend;

    const repoA = await repoService.create({
      projectId: source.id,
      slug: "svc-a",
    });
    const repoPath = backend.pathOf(repoA.backendRef);
    expect((await stat(`${repoPath}/HEAD`)).isFile()).toBe(true);

    // Colliding slug is refused on dry-run merge plan.
    await repoService.create({ projectId: target.id, slug: "svc-a" });
    const mergeService = alepha.inject(ProjectMergeService);
    const collisionPlan = await mergeService.merge(source.id, target.id, {
      dryRun: true,
    });
    expect(
      collisionPlan.steps.flatMap((step) => step.conflicts).length,
    ).toBeGreaterThan(0);

    // Removing the collision allows the merge; bare repo path on disk stays unchanged.
    await repoService.delete(target.id, "svc-a");
    const executed = await mergeService.merge(source.id, target.id, {
      dryRun: false,
    });
    expect(executed.steps.flatMap((step) => step.conflicts)).toEqual([]);
    const moved = await repoService.find(target.id, "svc-a");
    expect(moved?.backendRef).toBe(repoA.backendRef);
    expect((await stat(`${repoPath}/HEAD`)).isFile()).toBe(true);

    // Deleting target removes both bare repo on disk and database rows.
    await alepha.inject(ProjectDeletionService).deleteProject(target.id, {
      force: true,
    });
    expect(await repoService.find(target.id, "svc-a")).toBeUndefined();
    await expect(stat(`${repoPath}/HEAD`)).rejects.toThrow();
  });

  it("returns HTTP 503 when GitRepoLock is held on git-receive-pack", async ({
    expect,
  }) => {
    const owner = await createUserWithKey();
    const project = await createProjectWithBuild(owner.user, "Busy Proj");
    const repoService = alepha.inject(GitRepositoryService);
    const repo = await repoService.create({
      projectId: project.id,
      slug: "busy",
    });

    const lock = alepha.inject(GitRepoLock);
    const previousWaitMs = lock.waitMs;
    lock.waitMs = 80;
    const lease = await lock.acquire(repo.backendRef, { ttlMs: 10_000 });
    try {
      const res = await fetch(
        `${baseUrl}/${project.slug}/${repo.slug}.git/git-receive-pack`,
        {
          method: "POST",
          headers: {
            authorization: `Basic ${btoa(`lore:${owner.apiKey}`)}`,
            "content-type": "application/x-git-receive-pack-request",
          },
          body: new TextEncoder().encode("0000"),
        },
      );
      expect(res.status).toBe(503);
    } finally {
      lock.waitMs = previousWaitMs;
      await lease.release();
    }
  });

  it("emits zero security.open-write violations on authenticated git-receive-pack pushes (short and long routes) and rejects unauthenticated pushes (#Q5676)", async ({
    expect,
  }) => {
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const owner = await createUserWithKey();
    const project = await createProjectWithBuild(owner.user, "Gamma Sec");

    // 1. Short route: /:repo/git-receive-pack uses the default repository
    // automatically provisioned with slug === project.slug when `build` turns on.
    // 2. Long route: /:project/:repo/git-receive-pack uses an additional repo.
    await alepha
      .inject(GitRepositoryController)
      .createGitRepository.fetch(
        { params: { projectId: project.id }, body: { slug: "service" } },
        { user: owner.user },
      );

    recorder.clear();

    const pushRepo = async (name: string, remoteUrl: string) => {
      const local = join(workDir, name);
      await runGit(workDir, ["init", "-b", "main", local]);
      await writeFile(join(local, "README.md"), `${name} v1\n`);
      await runGit(local, ["add", "README.md"]);
      await runGit(local, ["commit", "-m", `initial ${name}`]);
      await runGit(local, ["remote", "add", "origin", remoteUrl]);
      await runGit(local, ["push", "-u", "origin", "main"]);

      await writeFile(join(local, "README.md"), `${name} v2\n`);
      await runGit(local, ["add", "README.md"]);
      await runGit(local, ["commit", "-m", `update ${name}`]);
      await runGit(local, ["push", "origin", "main"]);
    };

    await pushRepo(
      "short-repo",
      authedUrl(`${baseUrl}/${project.slug}.git`, owner.apiKey),
    );
    await pushRepo(
      "long-repo",
      authedUrl(`${baseUrl}/${project.slug}/service.git`, owner.apiKey),
    );

    // Confirm SecurityRuntimeRules is active and post-push DB writes actually executed
    // for both the short route (project.slug) and the long route ("service").
    expect(alepha.has(SecurityRuntimeRules)).toBe(true);
    const audits = await alepha
      .inject(AuditService)
      .find({ type: "code", action: "push" });
    expect(new Set(audits.content.map((a) => a.resourceId))).toEqual(
      new Set([project.slug, "service"]),
    );

    // Zero security.open-write violations across both routes and streamed flushes.
    expect(recorder.of("security.open-write")).toHaveLength(0);

    // Unauthenticated POST to git-receive-pack is rejected with 401 before any write.
    const unauthShort = await fetch(
      `${baseUrl}/${project.slug}.git/git-receive-pack`,
      {
        method: "POST",
        headers: { "content-type": "application/x-git-receive-pack-request" },
        body: new TextEncoder().encode("0000"),
      },
    );
    expect(unauthShort.status).toBe(401);

    const unauthLong = await fetch(
      `${baseUrl}/${project.slug}/service.git/git-receive-pack`,
      {
        method: "POST",
        headers: { "content-type": "application/x-git-receive-pack-request" },
        body: new TextEncoder().encode("0000"),
      },
    );
    expect(unauthLong.status).toBe(401);
    expect(recorder.of("security.open-write")).toHaveLength(0);
  });
});
