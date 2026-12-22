import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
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
  ProjectRepositoryService,
} from "@lore/core/api";
import {
  createPresetRanks,
  createTestMemberByProjectId,
} from "@lore/core/testing";
import {
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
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
  GitRepositoryService,
  LocalGitBackend,
  LoreBuildApi,
  LoreCodeForgeProvider,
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

    // 1. Unauthenticated -> 401 with WWW-Authenticate.
    const unauth = await fetch(
      `${baseUrl}/${project.slug}.git/info/refs?service=git-upload-pack`,
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("Basic");

    // 2. Stranger -> 404 (never reveals project existence).
    const strangerRes = await fetch(
      `${baseUrl}/${project.slug}.git/info/refs?service=git-upload-pack`,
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
      `${baseUrl}/${project.slug}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`lore:${viewer.apiKey}`)}`,
        },
      },
    );
    expect(viewerRead.status).toBe(200);
    const viewerWrite = await fetch(
      `${baseUrl}/${project.slug}.git/info/refs?service=git-receive-pack`,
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
      `${baseUrl}/${project.slug}.git/info/refs?service=git-upload-pack`,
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
      `${baseUrl}/${project.slug}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`lore:${owner.apiKey}`)}`,
        },
      },
    );
    expect(offRead.status).toBe(404);
    const offWrite = await fetch(
      `${baseUrl}/${project.slug}.git/info/refs?service=git-receive-pack`,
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

    const remoteUrl = authedUrl(`${baseUrl}/${project.slug}.git`, owner.apiKey);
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
    expect(match.repo).toBe(project.slug);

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

  it("handles BuildProjectMerge (moves rows, keeps bare repo path, refuses when both projects hold a repo) and BuildProjectDeletion", async ({
    expect,
  }) => {
    const owner = await createUserWithKey();
    const source = await createProjectWithBuild(owner.user, "Source Proj");
    const target = await createProjectWithBuild(owner.user, "Target Proj");
    const repoService = alepha.inject(GitRepositoryService);
    const backend = alepha.inject(GitBackend) as LocalGitBackend;

    const repoA = await repoService.requireByProject(source.id);
    const repoPath = backend.pathOf(repoA.backendRef);
    expect((await stat(`${repoPath}/HEAD`)).isFile()).toBe(true);

    // Both source and target have a repo -> refused on dry-run merge plan (#Q5694).
    const mergeService = alepha.inject(ProjectMergeService);
    const collisionPlan = await mergeService.merge(source.id, target.id, {
      dryRun: true,
    });
    expect(
      collisionPlan.steps.flatMap((step) => step.conflicts).length,
    ).toBeGreaterThan(0);

    // Removing the target's repo allows the merge; bare repo path on disk stays unchanged.
    await repoService.deleteAll(target.id);
    const executed = await mergeService.merge(source.id, target.id, {
      dryRun: false,
    });
    expect(executed.steps.flatMap((step) => step.conflicts)).toEqual([]);
    const moved = await repoService.findByProject(target.id);
    expect(moved?.backendRef).toBe(repoA.backendRef);
    expect((await stat(`${repoPath}/HEAD`)).isFile()).toBe(true);

    // Deleting target removes both bare repo on disk and database rows.
    await alepha.inject(ProjectDeletionService).deleteProject(target.id, {
      force: true,
    });
    expect(await repoService.findByProject(target.id)).toBeUndefined();
    await expect(stat(`${repoPath}/HEAD`)).rejects.toThrow();
  });

  it("returns HTTP 503 when GitRepoLock is held on git-receive-pack", async ({
    expect,
  }) => {
    const owner = await createUserWithKey();
    const project = await createProjectWithBuild(owner.user, "Busy Proj");
    const repoService = alepha.inject(GitRepositoryService);
    const repo = await repoService.requireByProject(project.id);

    const lock = alepha.inject(GitRepoLock);
    const previousWaitMs = lock.waitMs;
    lock.waitMs = 80;
    const lease = await lock.acquire(repo.backendRef, { ttlMs: 10_000 });
    try {
      const res = await fetch(
        `${baseUrl}/${project.slug}.git/git-receive-pack`,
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

  it("emits zero security.open-write violations on authenticated git-receive-pack pushes (short and legacy long routes) and rejects unauthenticated pushes (#Q5676)", async ({
    expect,
  }) => {
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const owner = await createUserWithKey();
    const project = await createProjectWithBuild(owner.user, "Gamma Sec");
    const longProject = await createProjectWithBuild(owner.user, "Delta Sec");

    // 1. Short route: /:project.git/git-receive-pack uses the project's single repository.
    // 2. Legacy long route: /:project/:project.git/git-receive-pack maps to the project's single repository.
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
      authedUrl(
        `${baseUrl}/${longProject.slug}/${longProject.slug}.git`,
        owner.apiKey,
      ),
    );

    // Confirm SecurityRuntimeRules is active and post-push DB writes actually executed
    // for both the short route (project.slug) and the legacy long route (longProject.slug).
    expect(alepha.has(SecurityRuntimeRules)).toBe(true);
    const audits = await alepha
      .inject(AuditService)
      .find({ type: "code", action: "push" });
    expect(new Set(audits.content.map((a) => a.resourceId))).toEqual(
      new Set([project.slug, longProject.slug]),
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
      `${baseUrl}/${longProject.slug}/${longProject.slug}.git/git-receive-pack`,
      {
        method: "POST",
        headers: { "content-type": "application/x-git-receive-pack-request" },
        body: new TextEncoder().encode("0000"),
      },
    );
    expect(unauthLong.status).toBe(401);
    expect(recorder.of("security.open-write")).toHaveLength(0);
  });

  it("clones more than the response limit without a response.too-large violation, by either URL (#Q5968)", async ({
    expect,
  }) => {
    const owner = await createUserWithKey();
    const project = await createProjectWithBuild(owner.user, "Heavy Forge");
    const remoteUrl = authedUrl(`${baseUrl}/${project.slug}.git`, owner.apiKey);
    const local = join(workDir, "heavy");
    await runGit(workDir, ["init", "-b", "main", local]);
    // Random bytes: a pack compresses anything else under the limit.
    await writeFile(join(local, "blob.bin"), randomBytes(5_500_000));
    await runGit(local, ["add", "blob.bin"]);
    await runGit(local, ["commit", "-m", "heavy"]);
    await runGit(local, ["push", remoteUrl, "main"]);

    const violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    violations.clear();
    for (const path of [project.slug, `${project.slug}/${project.slug}`]) {
      const cloned = join(workDir, `heavy-${path.length}`);
      await runGit(workDir, [
        "clone",
        authedUrl(`${baseUrl}/${path}.git`, owner.apiKey),
        cloned,
      ]);
      expect((await stat(join(cloned, "blob.bin"))).size).toBe(5_500_000);
    }
    violations.expectNone("response.too-large");
  });

  it("syncs Lore Git repositoryUrl, project_repositories, HTTP clone URL, and PR URL matching on project rename (#Q5730)", async ({
    expect,
  }) => {
    const owner = await createUserWithKey();
    const project = await createProjectWithBuild(owner.user, "Alpha Git");
    const oldSlug = project.slug!;
    const repos = alepha.inject(GitRepositoryService);
    const repo = await repos.findByProject(project.id);
    expect(repo).toBeTruthy();

    const forge = alepha.inject(LoreCodeForgeProvider);
    const projectRepos = alepha.inject(ProjectRepositoryService);
    const repoInfo = await forge.getProjectRepository(
      project.id,
      { id: repo!.id },
      { baseUrl },
    );
    await projectRepos.connectAccountless({
      projectId: project.id,
      user: owner.user,
      provider: "lore",
      baseUrl,
      repository: repoInfo,
      cloneUrl: `${baseUrl}/${oldSlug}.git`,
    });

    // Push a commit under the original slug.
    const seedDir = join(workDir, "rename-seed");
    await runGit(workDir, ["init", "-b", "main", seedDir]);
    await writeFile(join(seedDir, "hello.txt"), "renamed-ok\n");
    await runGit(seedDir, ["add", "hello.txt"]);
    await runGit(seedDir, ["commit", "-m", "initial commit"]);
    await runGit(seedDir, [
      "remote",
      "add",
      "origin",
      authedUrl(`${baseUrl}/${oldSlug}.git`, owner.apiKey),
    ]);
    await runGit(seedDir, ["push", "-u", "origin", "main"]);

    // Rename the project (including passing the unchanged old repositoryUrl as Settings does).
    const updated = await alepha
      .inject(ProjectController)
      .updateProjectById.fetch(
        {
          params: { id: project.id },
          body: {
            title: "Beta Git",
            repositoryUrl: `${baseUrl}/${oldSlug}.git`,
          },
        },
        { user: owner.user },
      );

    const newSlug = updated.data.slug!;
    expect(newSlug).not.toBe(oldSlug);
    expect(updated.data.repositoryUrl).toBe(`${baseUrl}/${newSlug}.git`);

    const conn = await projectRepos.connectionOf(project.id);
    expect(conn).toBeTruthy();
    expect(conn!.owner).toBe(newSlug);
    expect(conn!.fullPath).toBe(`${newSlug}/${repo!.slug}`);
    expect(conn!.formerNames).toContain(`${oldSlug}/${repo!.slug}`);

    // PR URL matching recognizes both the new slug and the former slug.
    expect(
      projectRepos.pullRequestNumberOf(
        conn!,
        `${baseUrl}/${newSlug}/code/pulls/7`,
      ),
    ).toBe(7);
    expect(
      projectRepos.pullRequestNumberOf(
        conn!,
        `${baseUrl}/${oldSlug}/code/pulls/7`,
      ),
    ).toBe(7);

    // Real git clone using the synced projects.repositoryUrl succeeds.
    const clonedDir = join(workDir, "rename-cloned");
    await runGit(workDir, [
      "clone",
      authedUrl(updated.data.repositoryUrl!, owner.apiKey),
      clonedDir,
    ]);
    const fileStat = await stat(join(clonedDir, "hello.txt"));
    expect(fileStat.isFile()).toBe(true);
  });
});
