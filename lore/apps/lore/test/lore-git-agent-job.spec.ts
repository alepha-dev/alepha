import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { CodeBrowserController } from "@lore/build/api";
import {
  AgentJobGitHub,
  CodeRepositoryController,
  HostJobService,
  ProjectCapabilityController,
  ProjectController,
} from "@lore/core/api";
import { hostJobs, jobRepositoryOf } from "@lore/core/schemas";
import { QuestController } from "@lore/plan/api";
import { quests } from "@lore/plan/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import {
  AlephaBucket,
  FileStorageProvider,
  MemoryFileStorageProvider,
} from "alepha/bucket";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

const execFileAsync = promisify(execFile);
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

const runGit = async (cwd: string, args: string[]) =>
  execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Lore",
      GIT_AUTHOR_EMAIL: "lore@noreply.localhost",
      GIT_COMMITTER_NAME: "Lore",
      GIT_COMMITTER_EMAIL: "lore@noreply.localhost",
    },
  });

class HostJobRepoHolder {
  public readonly hostJobs = $repository(hostJobs);
  public readonly quests = $repository(quests);
}

describe("LoreCodeForgeProvider & Bay agent jobs on Lore Git (#Q5378)", () => {
  let dataDir: string;
  let workDir: string;
  let alepha: Alepha;
  let baseUrl: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "lore-forge-data-"));
    workDir = await mkdtemp(join(tmpdir(), "lore-forge-work-"));
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: dataDir,
        APP_SECRET: "test-secret-for-lore-git-agent-job-spec",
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
      .with(HostJobRepoHolder);
    bootLore(alepha, ["api"]);
    await alepha.start();
    baseUrl = alepha.inject(NodeHttpServerProvider).hostname;
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(dataDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  const createOwner = async () => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    return { id: created.data.id, roles: created.data.roles };
  };

  it("connects a Lore Git repo without any Account, clones/pushes with lgt_ job token, records #Q commit, renews, and revokes on job end", async ({
    expect,
  }) => {
    const owner = await createOwner();
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch(
          { body: { title: "Lore Native" } },
          { user: owner },
        )
    ).data;

    // Enable `build` capability (no GitHub App, no external accounts).
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: true },
      },
      { user: owner },
    );

    const statusBefore = (
      await alepha
        .inject(CodeRepositoryController)
        .getCodeRepository.fetch(
          { params: { projectId: project.id } },
          { user: owner },
        )
    ).data;
    expect(statusBefore.available).toBe(false);
    expect(statusBefore.loreAvailable).toBe(true);

    // Enabling `build` auto-creates the project's single repository.
    const projectRepo = (
      await alepha
        .inject(CodeBrowserController)
        .getGitRepository.fetch(
          { params: { projectId: project.id } },
          { user: owner },
        )
    ).data.repository;

    // List and connect without any Account (provider: "lore").
    const listed = (
      await alepha
        .inject(CodeRepositoryController)
        .listCodeRepositories.fetch(
          { params: { projectId: project.id }, query: { provider: "lore" } },
          { user: owner },
        )
    ).data;
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(projectRepo.id);
    expect(listed[0]?.fullPath).toBe(`${project.slug}/${project.slug}`);

    const connected = (
      await alepha.inject(CodeRepositoryController).connectCodeRepository.fetch(
        {
          params: { projectId: project.id },
          body: { provider: "lore", repositoryId: projectRepo.id },
        },
        { user: owner },
      )
    ).data;
    expect(connected.connection.codeProvider).toBe("lore");
    expect(connected.connection.codeAccountId).toBeUndefined();
    expect(connected.connection.url).toBe(`${baseUrl}/${project.slug}/code`);

    // Verify jobRepositoryOf accepts same-origin http:// for lore provider, refuses cross-origin http://.
    const projectAfter = (
      await alepha
        .inject(ProjectController)
        .getProjectBySlug.fetch(
          { params: { slug: project.slug! } },
          { user: owner },
        )
    ).data;
    expect(projectAfter.repositoryUrl).toBe(`${baseUrl}/${project.slug}.git`);
    expect(projectAfter.repositoryProvider).toBe("lore");
    expect(
      jobRepositoryOf(projectAfter.repositoryUrl, {
        provider: "lore",
        origin: baseUrl,
      }),
    ).toBe(`${baseUrl}/${project.slug}.git`);
    expect(
      jobRepositoryOf("http://evil.example.com/a/b.git", {
        provider: "lore",
        origin: baseUrl,
      }),
    ).toBeUndefined();

    // Create a quest (#Q1) to verify #Q<n> commit recording on agent push.
    const quest = (
      await alepha.inject(QuestController).createQuest.fetch(
        {
          body: {
            projectId: project.id,
            title: "Ship agent push on Lore Git",
            area: "core",
            priority: "medium",
            size: 1,
            description: "Agent push integration test",
          },
        },
        { user: owner },
      )
    ).data;

    // Insert a running write HostJob (simulating Bay running an agent job).
    const jobsRepo = alepha.inject(HostJobRepoHolder).hostJobs;
    const job = await jobsRepo.create({
      id: crypto.randomUUID(),
      projectId: project.id,
      machineId: crypto.randomUUID(),
      kind: "agent",
      status: "running",
      startedBy: owner.id,
      queuedAt: new Date().toISOString(),
      input: {
        prompt: "Work #Q1",
        timeoutSeconds: 600,
        credential: "app",
        source: { mode: "write", branch: "main" },
      },
    });

    // Mint forge credential via AgentJobGitHub.
    const agentGit = alepha.inject(AgentJobGitHub);
    const cred = await agentGit.forgeCredentialFor(job);
    expect(cred).toBeDefined();
    expect(cred!.provider).toBe("lore");
    expect(cred!.username).toBe("lore-job");
    expect(cred!.token.startsWith("lgt_")).toBe(true);
    expect(cred!.host).toBe(new URL(baseUrl).host);

    // Renewal succeeds while job is running.
    const renewed = await alepha.inject(HostJobService).renewGitToken(job);
    expect(renewed?.provider).toBe("lore");
    expect(renewed?.token.startsWith("lgt_")).toBe(true);

    // Clone, commit referencing #Q<n>, and push using the lgt_ job token!
    const authed = new URL(projectAfter.repositoryUrl!);
    authed.username = cred!.username!;
    authed.password = cred!.token;

    const repoWork = join(workDir, "agent-checkout");
    await runGit(workDir, ["clone", authed.toString(), repoWork]);
    await writeFile(join(repoWork, "README.md"), "hello\n");
    await runGit(repoWork, ["add", "README.md"]);
    await runGit(repoWork, ["commit", "-m", "initial commit"]);
    await runGit(repoWork, ["push", "-u", "origin", "HEAD:refs/heads/main"]);

    await writeFile(join(repoWork, "feature.ts"), "export const ok = true;\n");
    await runGit(repoWork, ["add", "feature.ts"]);
    await runGit(repoWork, [
      "commit",
      "-m",
      `feat: implement quest #Q${quest.shortId}`,
    ]);
    const commitSha = (
      await runGit(repoWork, ["rev-parse", "HEAD"])
    ).stdout.trim();
    await runGit(repoWork, ["push", "origin", "main"]);

    // Verify commit was recorded on the quest via CodePushRecorder -> CommitReferenceRegistry -> Plan!
    const updatedQuest = (
      await alepha
        .inject(QuestController)
        .getQuestById.fetch({ params: { id: quest.id } }, { user: owner })
    ).data;
    expect(updatedQuest.commits?.some((c) => c.sha === commitSha)).toBe(true);

    // The same token held by the landing job: what its push lands is signed
    // by the Lander, with that job (#Q5921).
    const questRows = alepha.inject(HostJobRepoHolder).quests;
    const landingAt = new Date().toISOString();
    await questRows.updateById(quest.id, {
      acceptedAt: landingAt,
      completedAt: landingAt,
      landingAt,
    });
    await jobsRepo.updateById(job.id, {
      bot: "lander",
      startedAt: new Date().toISOString(),
      input: { ...job.input, source: { mode: "write", branch: "lore/land" } },
    });
    await writeFile(join(repoWork, "landed.ts"), "export const on = true;\n");
    await runGit(repoWork, ["add", "landed.ts"]);
    await runGit(repoWork, ["commit", "-m", `feat: #Q${quest.shortId}`]);
    await runGit(repoWork, ["push", "origin", "main"]);
    const landedQuest = await questRows.getById(quest.id);
    expect(landedQuest.landingAt).toBeUndefined();
    expect(landedQuest.history.at(-1)).toMatchObject({
      action: "landed",
      by: owner.id,
      bot: { handle: "lander", jobId: job.id },
    });
    await jobsRepo.updateById(job.id, { input: job.input });

    // Verify read-only job token can fetch (200) and cannot push (403).
    const readCred = await agentGit.forgeCredentialFor({
      ...job,
      input: { ...job.input, source: { mode: "read" } },
    });
    const readFetch = await fetch(
      `${baseUrl}/${project.slug}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`${readCred!.username}:${readCred!.token}`)}`,
        },
      },
    );
    expect(readFetch.status).toBe(200);
    const readPush = await fetch(
      `${baseUrl}/${project.slug}.git/info/refs?service=git-receive-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`${readCred!.username}:${readCred!.token}`)}`,
        },
      },
    );
    expect(readPush.status).toBe(403);

    // Complete the job -> token is immediately rejected (401) and renewGitToken returns undefined.
    const endedJob = await jobsRepo.updateById(job.id, {
      status: "succeeded",
      endedAt: new Date().toISOString(),
    });
    expect(
      await alepha.inject(HostJobService).renewGitToken(endedJob),
    ).toBeUndefined();

    const afterEnd = await fetch(
      `${baseUrl}/${project.slug}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa(`${cred!.username}:${cred!.token}`)}`,
        },
      },
    );
    expect(afterEnd.status).toBe(401);
  });
});
