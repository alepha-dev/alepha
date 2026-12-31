import {
  AccountService,
  AgentJobs,
  Lander,
  LoreCoreApi,
  ProjectCapabilityController,
  ProjectController,
  ProjectMachineController,
  ProjectStatusBarController,
  PromptRegistry,
  QualityController,
} from "@lore/core/api";
import { accounts, machines } from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { hostJobs } from "../src/api/entities/hostJobs.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

class TestRows {
  public readonly jobs = $repository(hostJobs);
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
  lander: Lander;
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
    lander: alepha.inject(Lander),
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

  it("lists the branches waiting to land, the landing job, and gates Land now on prompts + host + merge policy (#Q5777)", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const project = (
      await ctx.projectController.createProject.fetch(
        { body: { title: "Forge" } },
        { user: owner },
      )
    ).data;

    ctx.lander.registerQuestFlowBranchDiscoverer(async (projectId) =>
      projectId === project.id
        ? [
            {
              branch: "e/4",
              quests: [{ shortId: 40, title: "Bar" }],
              epic: { number: 4, title: "Status bar" },
            },
            {
              branch: "q/12",
              quests: [{ shortId: 12, title: "Fix links" }],
            },
          ]
        : [],
    );

    const read = async () =>
      (
        await ctx.statusBarController.getProjectStatusBar.fetch(
          { params: { projectId: project.id } },
          { user: owner },
        )
      ).data;

    // Without Prompts enabled, the branches show up but Land now does not.
    const withoutPrompts = await read();
    expect(withoutPrompts.landing).toEqual({
      branches: [
        {
          branch: "e/4",
          quests: [{ shortId: 40, title: "Bar" }],
          epic: { number: 4, title: "Status bar" },
        },
        {
          branch: "q/12",
          quests: [{ shortId: 12, title: "Fix links" }],
        },
      ],
      canLand: false,
    });

    // Enable Prompts, register the land built-in and a mock agent runner choice.
    await ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: project.id, key: "prompts" },
        body: { enabled: true },
      },
      { user: owner },
    );
    ctx.promptRegistry.register({
      name: "land",
      title: "Land",
      description: "Land the branches",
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
      writeRules: async () => [],
    });

    expect((await read()).landing?.canLand).toBe(true);

    // A landing job in flight: shown, and Land now is off.
    const job = await ctx.rows.jobs.create({
      projectId: project.id,
      kind: "agent",
      status: "queued",
      prompt: "land",
      input: {
        agent: "claude",
        timeoutSeconds: 1800,
        source: { mode: "write", branch: "lore/land" },
      },
      queuedAt: new Date().toISOString(),
    });
    const landing = await read();
    expect(landing.landing?.job).toEqual({ id: job.id, status: "queued" });
    expect(landing.landing?.canLand).toBe(false);
    await ctx.rows.jobs.updateById(job.id, { status: "succeeded" });

    // Under the "review" policy Land now still lands, by hand (#E246).
    await ctx.projectController.updateProjectById.fetch(
      {
        params: { id: project.id },
        body: { jobMergePolicy: "review" },
      },
      { user: owner },
    );
    const underReview = await read();
    expect(underReview.landing?.branches).toHaveLength(2);
    expect(underReview.landing?.canLand).toBe(true);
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

    // The next run of the day measures no branches and no statements (#Q6715).
    await ctx.qualityController.pushQualityRun.fetch(
      {
        params: { projectId: project.id },
        body: {
          commitSha: "5555666677778888",
          branch: "main",
          coverage: { lines: 85, functions: 81 },
          tests: { total: 120, passed: 120, failed: 0, skipped: 0 },
          durationMs: 1200,
        },
      },
      { user: owner },
    );
    const partial = (
      await ctx.statusBarController.getProjectStatusBar.fetch(
        { params: { projectId: project.id } },
        { user: owner },
      )
    ).data;
    expect(partial.coverage).toMatchObject({ lines: 85, functions: 81 });
    expect(partial.coverage?.branches).toBeUndefined();
    expect(partial.coverage?.statements).toBeUndefined();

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
});
