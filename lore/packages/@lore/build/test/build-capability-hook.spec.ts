import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  LoreCoreApi,
  ProjectCapabilityController,
  ProjectController,
} from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import {
  GitBackend,
  GitRepositoryService,
  type LocalGitBackend,
  LoreBuildApi,
} from "../src/api/index.ts";

/**
 * Auto-creation of a default Lore Git repository when `build` is enabled
 * (#Q5629): triggers on both `createProject` and `setCapability`, and stays
 * idempotent when any repository already exists.
 */
describe("build capability default repository hook (#Q5629)", () => {
  let alepha: Alepha | undefined;
  let dataDir: string | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    if (dataDir) {
      await rm(dataDir, { recursive: true, force: true });
      dataDir = undefined;
    }
  });

  const boot = async () => {
    dataDir = await mkdtemp(join(tmpdir(), "lore-build-hook-"));
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
        DATA_DIR: dataDir,
      },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with(LoreCoreApi)
      .with(LoreBuildApi);

    await alepha.start();

    const created = await alepha
      .inject(UserService)
      .createUser({ username: "owner" });
    const owner = { id: created.id, roles: ["user"] };

    return {
      alepha,
      owner,
      projects: alepha.inject(ProjectController),
      capabilities: alepha.inject(ProjectCapabilityController),
      repos: alepha.inject(GitRepositoryService),
      backend: alepha.inject(GitBackend) as LocalGitBackend,
    };
  };

  it("auto-creates a default repo named after project.slug when build is enabled at project creation", async ({
    expect,
  }) => {
    const ctx = await boot();
    const project = (
      await ctx.projects.createProject.fetch(
        {
          body: {
            title: "Rocket Ship",
            capabilities: [{ key: "build" }],
          },
        },
        { user: ctx.owner },
      )
    ).data;

    const repo = await ctx.repos.findByProject(project.id);
    expect(repo).toMatchObject({
      projectId: project.id,
      slug: project.slug,
      defaultBranch: "main",
      createdBy: ctx.owner.id,
    });
    expect(
      (await stat(`${ctx.backend.pathOf(repo!.backendRef)}/HEAD`)).isFile(),
    ).toBe(true);
  });

  it("auto-creates a default repo when build is turned on in Settings and enforces 1 repo per project", async ({
    expect,
  }) => {
    const ctx = await boot();
    const project = (
      await ctx.projects.createProject.fetch(
        {
          body: {
            title: "Solar Wind",
            capabilities: [{ key: "plan" }],
          },
        },
        { user: ctx.owner },
      )
    ).data;

    expect(await ctx.repos.findByProject(project.id)).toBeUndefined();

    // Turning build on for the first time creates `<project.slug>`.
    await ctx.capabilities.setCapability.fetch(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: true },
      },
      { user: ctx.owner },
    );

    const first = await ctx.repos.findByProject(project.id);
    expect(first?.slug).toBe(project.slug);
    expect(first?.defaultBranch).toBe("main");

    // Turning build off and back on is idempotent: no duplicate repo created.
    await ctx.capabilities.setCapability.fetch(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: false },
      },
      { user: ctx.owner },
    );
    await ctx.capabilities.setCapability.fetch(
      {
        params: { projectId: project.id, key: "build" },
        body: { enabled: true },
      },
      { user: ctx.owner },
    );
    const second = await ctx.repos.findByProject(project.id);
    expect(second?.id).toBe(first?.id);

    // Creating a second repository in the same project is refused (1 project = 1 repo, #Q5694).
    await expect(
      ctx.repos.create({
        projectId: project.id,
        slug: "custom-service",
      }),
    ).rejects.toThrow(/already has a git repository/i);
  });
});
