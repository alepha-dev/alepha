import {
  AccountService,
  AgentJobs,
  LoreCoreApi,
  ProjectCapabilityController,
  ProjectController,
  ProjectMachineController,
  ProjectStatusBarController,
  PromptRegistry,
  QualityController,
} from "@lore/core/api";
import {
  accounts,
  machines,
  projectRepositories,
  pullRequests,
} from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

class TestRows {
  public readonly repositories = $repository(projectRepositories);
  public readonly prs = $repository(pullRequests);
  public readonly machines = $repository(machines);
  public readonly accounts = $repository(accounts);
}

interface TestContext {
  alepha: Alepha;
  adminUserController: AdminUserController;
  projectController: ProjectController;
  capabilityController: ProjectCapabilityController;
  statusBarController: ProjectStatusBarController;
  qualityController: QualityController;
  accountService: AccountService;
  machineController: ProjectMachineController;
  promptRegistry: PromptRegistry;
  agentJobs: AgentJobs;
  rows: TestRows;
  fakeProvider: FakeProvider;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "status-bar-spec-secret-key-0123456789",
    },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreCoreApi);
  alepha.with(TestRows);

  await alepha.start();

  return {
    alepha,
    adminUserController: alepha.inject(AdminUserController),
    projectController: alepha.inject(ProjectController),
    capabilityController: alepha.inject(ProjectCapabilityController),
    statusBarController: alepha.inject(ProjectStatusBarController),
    qualityController: alepha.inject(QualityController),
    accountService: alepha.inject(AccountService),
    machineController: alepha.inject(ProjectMachineController),
    promptRegistry: alepha.inject(PromptRegistry),
    agentJobs: alepha.inject(AgentJobs),
    rows: alepha.inject(TestRows),
    fakeProvider: alepha.inject(FakeProvider),
  };
};

const createTestUser = async (ctx: TestContext) => {
  const fakeUser = ctx.fakeProvider.generate(userDataSchema);
  const response = await ctx.adminUserController.createUser.fetch(
    { body: { ...fakeUser, roles: ["user"] } },
    { user: adminUser },
  );
  return { id: response.data.id, roles: response.data.roles };
};

describe("ProjectStatusBarController", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("returns an empty object for a fresh project with no signals", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const project = (
      await ctx.projectController.createProject.fetch(
        { body: { title: "Sparse" } },
        { user: owner },
      )
    ).data;

    const status = (
      await ctx.statusBarController.getProjectStatusBar.fetch(
        { params: { projectId: project.id } },
        { user: owner },
      )
    ).data;

    expect(status).toEqual({});
  });

  it("returns connected repository PRs and gates canLand on prompts + host + merge policy", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const project = (
      await ctx.projectController.createProject.fetch(
        { body: { title: "Forge" } },
        { user: owner },
      )
    ).data;

    await ctx.rows.repositories.create({
      projectId: project.id,
      codeProvider: "github",
      baseUrl: "https://github.com",
      repositoryId: 42,
      owner: "acme",
      name: "app",
      fullPath: "acme/app",
      defaultBranch: "main",
      installationId: 100,
      connectedAt: new Date().toISOString(),
      connectedBy: owner.id,
    });

    await ctx.rows.prs.create({
      projectId: project.id,
      codeProvider: "github",
      baseUrl: "https://github.com",
      repositoryId: 42,
      repository: "acme/app",
      number: 12,
      title: "Add status bar",
      url: "https://github.com/acme/app/pull/12",
      authorLogin: "alex",
      headRef: "feat/status-bar",
      baseRef: "main",
      headSha: "aaaa1111",
      state: "open",
      checks: "passing",
      review: "approved",
    });

    await ctx.rows.prs.create({
      projectId: project.id,
      codeProvider: "github",
      baseUrl: "https://github.com",
      repositoryId: 42,
      repository: "acme/app",
      number: 11,
      title: "WIP refactor",
      url: "https://github.com/acme/app/pull/11",
      authorLogin: "alex",
      headRef: "wip/refactor",
      baseRef: "main",
      headSha: "bbbb2222",
      state: "draft",
      checks: "failing",
      review: "none",
    });

    // Without Prompts enabled, PRs show up but canLand is false.
    const withoutPrompts = (
      await ctx.statusBarController.getProjectStatusBar.fetch(
        { params: { projectId: project.id } },
        { user: owner },
      )
    ).data;

    expect(withoutPrompts.pullRequests).toMatchObject({
      source: "github",
      repository: "acme/app",
      repositoryUrl: "https://github.com/acme/app",
      openCount: 1,
      draftCount: 1,
      total: 2,
      failingCount: 1,
      readyCount: 0,
      canLand: false,
      landingBusy: false,
    });
    expect(withoutPrompts.pullRequests?.items.map((it) => it.number)).toEqual([
      12, 11,
    ]);
    expect(withoutPrompts.pullRequests?.items[0]?.canLand).toBe(false);

    // Enable Prompts, register land-pull-requests built-in and a mock agent runner choice.
    await ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: project.id, key: "prompts" },
        body: { enabled: true },
      },
      { user: owner },
    );
    ctx.promptRegistry.register({
      name: "land-pull-requests",
      title: "Land pull requests",
      description: "Land PRs",
      args: [],
      source: "write",
      permission: "quest:update",
      text: "Land",
      oneShot: true,
    });
    ctx.agentJobs.register({
      start: async () => {
        throw new Error("not used");
      },
      runBuiltin: async () => ({}),
      resolve: async () => {
        throw new Error("not used");
      },
      choices: async () => [{ host: "builder-1", agent: "claude" }],
    });

    const withPrompts = (
      await ctx.statusBarController.getProjectStatusBar.fetch(
        { params: { projectId: project.id } },
        { user: owner },
      )
    ).data;

    expect(withPrompts.pullRequests?.canLand).toBe(true);
    expect(withPrompts.pullRequests?.readyCount).toBe(1);
    expect(withPrompts.pullRequests?.items[0]?.canLand).toBe(true);
    // Draft PRs cannot be handed to the lander.
    expect(withPrompts.pullRequests?.items[1]?.canLand).toBe(false);

    // Switching merge policy to "review" disables landing.
    await ctx.projectController.updateProjectById.fetch(
      {
        params: { id: project.id },
        body: { jobMergePolicy: "review" },
      },
      { user: owner },
    );

    const underReview = (
      await ctx.statusBarController.getProjectStatusBar.fetch(
        { params: { projectId: project.id } },
        { user: owner },
      )
    ).data;
    expect(underReview.pullRequests?.canLand).toBe(false);
  });

  it("returns default agent quota, online/offline machines, and quality coverage when configured", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const project = (
      await ctx.projectController.createProject.fetch(
        { body: { title: "OpsHub" } },
        { user: owner },
      )
    ).data;

    // Enable Reports > Quality option and push two coverage runs.
    await ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: project.id, key: "reports" },
        body: { enabled: true, options: { quality: true } },
      },
      { user: owner },
    );
    await ctx.qualityController.pushQualityRun.fetch(
      {
        params: { projectId: project.id },
        body: {
          commitSha: "1111222233334444",
          branch: "main",
          coverage: {
            lines: 84.5,
            statements: 82,
            functions: 80,
            branches: 74,
          },
          tests: { total: 120, passed: 120, failed: 0, skipped: 0 },
          durationMs: 1200,
        },
      },
      { user: owner },
    );

    // Create two machines: one online, one offline.
    const m1 = (
      await ctx.machineController.createMachine.fetch(
        {
          params: { projectId: project.id },
          body: { slug: "vps-1", label: "VPS 1" },
        },
        { user: owner },
      )
    ).data;
    const m2 = (
      await ctx.machineController.createMachine.fetch(
        {
          params: { projectId: project.id },
          body: { slug: "vps-2", label: "VPS 2" },
        },
        { user: owner },
      )
    ).data;
    await ctx.rows.machines.updateById(m1.machine.id, {
      connectedAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    });
    await ctx.rows.machines.updateById(m2.machine.id, {
      offlineSince: new Date().toISOString(),
    });

    // Create a default Claude agent account with quota windows.
    const account = await ctx.accountService.create(
      project.id,
      {
        name: "claude-team",
        provider: "claude",
        capabilities: ["agent"],
        config: { kind: "subscription" },
        secret: "sk-ant-oat01-test-token-value-1234567890",
      },
      owner,
    );
    const futureReset = new Date(Date.now() + 2 * 3_600_000).toISOString();
    await ctx.rows.accounts.updateById(account.id, {
      quota: [
        {
          window: "five_hour",
          status: "allowed",
          utilization: 0.42,
          resetsAt: futureReset,
          seenAt: new Date().toISOString(),
        },
        {
          window: "seven_day",
          status: "allowed_warning",
          utilization: 0.78,
          resetsAt: futureReset,
          seenAt: new Date().toISOString(),
        },
      ],
    });

    const status = (
      await ctx.statusBarController.getProjectStatusBar.fetch(
        { params: { projectId: project.id } },
        { user: owner },
      )
    ).data;

    expect(status.coverage).toMatchObject({
      lines: 84.5,
      statements: 82,
      functions: 80,
      branches: 74,
      testsTotal: 120,
      testsPassed: 120,
      testsFailed: 0,
      branch: "main",
    });

    expect(status.machines).toMatchObject({
      online: 1,
      offline: 1,
      total: 2,
    });
    expect(status.machines?.items.map((it) => it.slug).sort()).toEqual([
      "vps-1",
      "vps-2",
    ]);

    expect(status.agentQuota).toMatchObject({
      name: "claude-team",
      provider: "claude",
      source: "account",
    });
    expect(status.agentQuota?.windows).toEqual([
      expect.objectContaining({ label: "5h", usedPercent: 42 }),
      expect.objectContaining({ label: "7d", usedPercent: 78 }),
    ]);

    // Turning off Reports > Quality hides coverage while keeping machines & quota.
    await ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: project.id, key: "reports" },
        body: { enabled: true, options: { quality: false } },
      },
      { user: owner },
    );

    const noQuality = (
      await ctx.statusBarController.getProjectStatusBar.fetch(
        { params: { projectId: project.id } },
        { user: owner },
      )
    ).data;
    expect(noQuality.coverage).toBeUndefined();
    expect(noQuality.machines?.total).toBe(2);
    expect(noQuality.agentQuota?.name).toBe("claude-team");
  });

  it("builds Lore Git repositoryUrl with /code so pulls links stay in-app (#Q5689)", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const project = (
      await ctx.projectController.createProject.fetch(
        { body: { title: "Acme" } },
        { user: owner },
      )
    ).data;

    await ctx.rows.repositories.create({
      projectId: project.id,
      codeProvider: "lore",
      baseUrl: "https://lore.alepha.app",
      repositoryId: 7,
      owner: project.slug,
      name: project.slug,
      fullPath: `${project.slug}/${project.slug}`,
      defaultBranch: "main",
      connectedAt: new Date().toISOString(),
      connectedBy: owner.id,
    });

    await ctx.rows.prs.create({
      projectId: project.id,
      codeProvider: "lore",
      baseUrl: "https://lore.alepha.app",
      repositoryId: 7,
      repository: `${project.slug}/${project.slug}`,
      number: 3,
      title: "Fix status bar links",
      url: `https://lore.alepha.app/${project.slug}/code/pulls/3`,
      authorLogin: "owner",
      headRef: "fix/status-bar",
      baseRef: "main",
      headSha: "cccc3333",
      state: "open",
      checks: "passing",
      review: "none",
    });

    const status = (
      await ctx.statusBarController.getProjectStatusBar.fetch(
        { params: { projectId: project.id } },
        { user: owner },
      )
    ).data;

    expect(status.pullRequests).toMatchObject({
      source: "lore",
      repositoryUrl: `https://lore.alepha.app/${project.slug}/code`,
      total: 1,
    });
  });
});
