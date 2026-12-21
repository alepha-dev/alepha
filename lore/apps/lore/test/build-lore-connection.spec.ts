import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  GitRepositoryService,
  LocalGitBackend,
  LoreRepoConnection,
} from "@lore/build/api";
import {
  BuiltinBotRegistry,
  CodeForgeRegistry,
  CodeRepositoryController,
  ProjectController,
  ProjectRepositoryService,
} from "@lore/core/api";
import { hostJobs, projectRepositories, projects } from "@lore/core/schemas";
import { QuestLandingService } from "@lore/plan/api";
import { AgentJobService } from "@lore/prompts/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it } from "vitest";

import { GitHistory } from "../../../packages/@lore/build/test/fixtures/codeRepo.ts";
import { bootLore } from "./fixtures/bootLore.ts";

class ConnectionProbe {
  public readonly projects = $repository(projects);
  public readonly rows = $repository(projectRepositories);
  public readonly jobs = $repository(hostJobs);
}

/**
 * Build on means a working Lore repository (#Q5850): a project that never
 * ran `repo connect` is connected to its Lore repository, and every reader
 * of the connection finds it.
 */
describe("Build on connects the Lore repository (#Q5850)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function boot() {
    const dir = mkdtempSync(join(tmpdir(), "lore-connection-"));
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: join(dir, "data"),
        PUBLIC_URL: "https://lore.example.app",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(AlephaMcp);
    bootLore(alepha, ["api", "mcp"]);
    const probe = alepha.inject(ConnectionProbe);
    await alepha.start();
    cleanups.push(async () => {
      await alepha.stop();
      rmSync(dir, { recursive: true, force: true });
    });
    const faker = alepha.inject(FakeProvider);
    const fake = faker.generate(
      z.object({ username: z.string(), email: z.email() }),
    );
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: { id: crypto.randomUUID(), roles: ["admin"] } },
      );
    const owner = { id: created.data.id, roles: created.data.roles };
    const createProject = async (build: boolean) =>
      (
        await alepha.inject(ProjectController).createProject.fetch(
          {
            body: {
              title: `Conn ${crypto.randomUUID().slice(0, 8)}`,
              capabilities: [
                { key: "plan", options: { epics: true } },
                ...(build ? [{ key: "build" as const }] : []),
                { key: "prompts" },
              ],
            },
          },
          { user: owner },
        )
      ).data;
    return { alepha, dir, probe, owner, createProject };
  }

  it("connects at creation, and every reader finds the repository", async ({
    expect,
  }) => {
    const { alepha, dir, probe, owner, createProject } = await boot();
    const project = await createProject(true);

    const row = await probe.projects.findById(project.id);
    expect(row?.repositoryProvider).toBe("lore");
    expect(row?.repositoryUrl).toBe(
      `https://lore.example.app/${project.slug}.git`,
    );
    const connection = await alepha
      .inject(ProjectRepositoryService)
      .connectionOf(project.id);
    expect(connection).toMatchObject({
      codeProvider: "lore",
      connectedBy: owner.id,
    });

    // Agent jobs check out the repository.
    expect(
      await alepha.inject(AgentJobService).repositoryOf(project.id),
    ).toBeTruthy();
    // The repository-needing built-in (`@lander`) is usable.
    const usable = await alepha
      .inject(BuiltinBotRegistry)
      .usable(project.id, ["lander"]);
    expect(usable.map((bot) => bot.handle)).toEqual(["lander"]);

    // Landing on complete sees an unmerged quest branch.
    const repo = await alepha
      .inject(GitRepositoryService)
      .requireByProject(project.id);
    const history = new GitHistory(
      join(dir, "work"),
      alepha.inject(LocalGitBackend).pathOf(repo.backendRef),
    );
    history.commit("init", { "README.md": "hello\n" });
    history.git("push", "--quiet", history.remote, "main");
    history.checkout("-b", "q/1");
    history.commit("feat: one (#Q1)", { "one.ts": "export const one = 1;\n" });
    history.git("push", "--quiet", history.remote, "q/1");
    expect(
      await alepha
        .inject(QuestLandingService)
        .landsOnComplete({ shortId: 1, projectId: project.id }, null, row),
    ).toBe(true);

    // connect --provider lore changes nothing and says so.
    const again = await alepha
      .inject(CodeRepositoryController)
      .connectCodeRepository.fetch(
        { params: { projectId: project.id }, body: { provider: "lore" } },
        { user: owner },
      );
    expect(again.data.alreadyConnected).toBe(true);
    expect(again.data.connection.fullPath).toBe(connection!.fullPath);

    // The Lore connection is not disconnected while Build is on.
    await expect(
      alepha
        .inject(CodeRepositoryController)
        .disconnectCodeRepository.fetch(
          { params: { projectId: project.id } },
          { user: owner },
        ),
    ).rejects.toThrow(/stays connected while Build is on/);
  });

  it("connects when Build is turned on, and backfills a project that had it on before", async ({
    expect,
  }) => {
    const { alepha, probe, createProject } = await boot();
    const project = await createProject(false);
    expect(
      await alepha.inject(ProjectRepositoryService).connectionOf(project.id),
    ).toBeUndefined();

    // A project from before this change: a repository, no connection.
    await alepha.inject(GitRepositoryService).ensureDefault(project.id);
    const other = await createProject(true);
    await probe.rows.deleteMany({ projectId: { eq: other.id } });
    await probe.projects.updateById(other.id, {
      repositoryUrl: undefined,
      repositoryProvider: undefined,
    });
    expect(
      await alepha.inject(ProjectRepositoryService).connectionOf(other.id),
    ).toBeUndefined();

    const connection = alepha.inject(LoreRepoConnection);
    // `project` has a repository but Build off: left alone.
    expect(await connection.backfill()).toBe(1);
    expect(
      (await alepha.inject(ProjectRepositoryService).connectionOf(other.id))
        ?.codeProvider,
    ).toBe("lore");
    expect(
      await alepha.inject(ProjectRepositoryService).connectionOf(project.id),
    ).toBeUndefined();
    // A second run writes nothing.
    expect(await connection.backfill()).toBe(0);
  });

  it("Move to Lore refuses while a job runs or the tip is missing, then switches", async ({
    expect,
  }) => {
    const { alepha, dir, probe, owner, createProject } = await boot();
    const project = await createProject(true);
    const repo = await alepha
      .inject(GitRepositoryService)
      .requireByProject(project.id);
    const history = new GitHistory(
      join(dir, "work"),
      alepha.inject(LocalGitBackend).pathOf(repo.backendRef),
    );
    const first = history.commit("init", { "README.md": "hello\n" });
    history.git("push", "--quiet", history.remote, "main");
    const second = history.commit("two", { "two.ts": "2\n" });

    // The project moved to GitHub meanwhile (a row as a connect writes it).
    await probe.rows.deleteMany({ projectId: { eq: project.id } });
    await probe.rows.create({
      id: crypto.randomUUID(),
      projectId: project.id,
      codeProvider: "github",
      baseUrl: "https://github.com",
      repositoryId: 4242,
      owner: "acme",
      name: "crm",
      fullPath: "acme/crm",
      defaultBranch: "main",
      installationId: 7,
      connectedAt: new Date().toISOString(),
    });
    await probe.projects.updateById(project.id, {
      repositoryUrl: "https://github.com/acme/crm",
      repositoryProvider: "github",
    });
    // GitHub answers its default branch's tip: the second commit.
    const forges = alepha.inject(CodeForgeRegistry);
    const github = forges.require("github");
    forges.register({ ...github, branchHead: async () => second });

    const move = () =>
      alepha
        .inject(CodeRepositoryController)
        .moveCodeRepositoryToLore.fetch(
          { params: { projectId: project.id } },
          { user: owner },
        );

    // A queued agent job holds the move.
    const job = await probe.jobs.create({
      id: crypto.randomUUID(),
      projectId: project.id,
      kind: "agent",
      status: "queued",
      input: { timeoutSeconds: 60 },
      queuedAt: new Date().toISOString(),
    });
    await expect(move()).rejects.toThrow(/queued or running/);
    await probe.jobs.updateById(job.id, { status: "succeeded" });

    // The Lore repository has only the first commit.
    expect(first).not.toBe(second);
    await expect(move()).rejects.toThrow(/lore code import/);

    history.git("push", "--quiet", history.remote, "main");
    const moved = await move();
    expect(moved.data.connection.codeProvider).toBe("lore");
    const row = await probe.projects.findById(project.id);
    expect(row?.repositoryProvider).toBe("lore");
    expect(row?.repositoryUrl).toBe(
      `https://lore.example.app/${project.slug}.git`,
    );
  });
});
