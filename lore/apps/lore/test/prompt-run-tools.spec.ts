import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  HostJobService,
  JobKeyService,
  MachineCommandTransport,
  ProjectSecurityService,
  RunKeyService,
} from "@lore/core/api";
import { hostJobs, projects } from "@lore/core/schemas";
import { createTestMemberByProjectId } from "@lore/core/testing";
import {
  ConnectedMachineTransport,
  createTestMachine,
} from "@lore/core/testing/machines";
import { ReleaseController } from "@lore/plan/api";
import { createTestEpic, createTestQuest } from "@lore/plan/testing";
import {
  AgentHostController,
  PromptController,
  PromptTriggers,
} from "@lore/prompts/api";
import { prompts } from "@lore/prompts/schemas";
import { artifacts } from "@lore/ship/schemas";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { ApiKeyController } from "alepha/api/keys";
import { RankService } from "alepha/api/organizations";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm, ormRulesOptions } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";
import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

/**
 * Run a prompt on an Agent host from the CLI or MCP (#Q4282, after #Q4225):
 * `runPrompt` on the built-ins that read or write code, a custom prompt,
 * `listProjectAgentHosts`, and `prompt_run` called with a job's own key,
 * which is refused (#Q4222).
 */
class Repos {
  jobs = $repository(hostJobs);
  projects = $repository(projects);
  prompts = $repository(prompts);
  artifacts = $repository(artifacts);
}

const setup = async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lore-agent-run-"));
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      DATA_DIR: dataDir,
    },
  });
  alepha.with({
    provide: MachineCommandTransport,
    use: ConnectedMachineTransport,
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);
  const entities = alepha.inject(TestEntityRepositories);
  const repos = alepha.inject(Repos);
  const violations = alepha.inject(RuntimeViolationRecorder);
  await registerTestMachines(alepha);
  await alepha.start();
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  const user = await entities.users.create({});
  const owner: UserAccountToken = { id: user.id, roles: ["user"] };
  const machine = await createTestMachine(alepha, {
    slug: "agent-1",
    createdBy: user.id,
    runners: {
      tools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2.1.7",
          signedIn: true,
        },
        { name: "git", kind: "tool", found: true, version: "2.43.0" },
      ],
    },
  });
  /**
   * A member who may run a custom prompt, and holds neither `ci:run` nor
   * `release:manage`.
   */
  const addOperator = async (): Promise<UserAccountToken> => {
    const member = await entities.users.create({});
    await alepha.inject(RankService).save(
      await alepha
        .inject(ProjectSecurityService)
        .organizationIdOf(machine.projectId),
      {
        key: "operator",
        name: "Operator",
        permissions: [
          "project:read",
          "machine:read",
          "machine:update",
          "release:read",
        ],
      },
      owner,
    );
    await createTestMemberByProjectId(alepha, machine.projectId, member.id, {
      rank: "operator",
    });
    return { id: member.id, roles: ["user"] };
  };
  return {
    alepha,
    addOperator,
    dataDir,
    repos,
    owner,
    projectId: machine.projectId,
    baseUrl: alepha.inject(NodeHttpServerProvider).hostname,
    prompts: alepha.inject(PromptController),
    violations,
  };
};

type World = Awaited<ReturnType<typeof setup>>;

const mcp = async (w: World, token: string, name: string, args: object) => {
  const response = await fetch(`${w.baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  return (await response.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
    error?: { message?: string };
  };
};

const run = (w: World, name: string, body: Record<string, unknown> = {}) =>
  w.prompts.runPrompt.run(
    { params: { projectId: w.projectId, name }, body: body as never },
    { user: w.owner },
  );

describe("lore prompt run, and prompt_run", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
    await rm(w.dataDir, { recursive: true, force: true });
  });

  it("checks the dependencies as a read job, and updates them as a write job on the run's b/<job> branch (#Q4252, #Q5816)", async ({
    expect,
  }) => {
    await w.repos.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
    const check = await run(w, "security-check");
    const read = await w.repos.jobs.getOne({
      where: { id: { eq: check.jobId } },
    });
    expect(read.input).toMatchObject({
      workspace: "security",
      source: { mode: "read" },
    });
    expect(read.input.prompt).toContain("Check the dependencies");
    expect(read.input.prompt).toContain("One quest per vulnerable package");

    const update = await run(w, "dependency-update");
    const write = await w.repos.jobs.getOne({
      where: { id: { eq: update.jobId } },
    });
    const name = `job-${write.id.slice(0, 8)}`;
    expect(write.input).toMatchObject({
      workspace: name,
      source: { mode: "write", branch: `b/${write.id.slice(0, 8)}` },
    });
    // The run files its quest first and works on the run's `b/<job>`
    // (#Q5816), which the quest records.
    expect(write.input.prompt).toContain("file the run's quest");
    expect(write.input.prompt).toContain("this run's one branch");
    expect(write.input.prompt).not.toContain("q/<id>");
    // No free-text package list (#Q4275): a minor or a patch behind.
    expect(write.input.prompt).not.toContain("## This run's request");
    expect(write.input.prompt).toContain("Do **not** open a pull request");
    // The repository's own package manager, never a second lockfile, and
    // the rules that let it run unattended (#Q4345).
    expect(write.input.prompt).toContain(
      "Name it from the lockfile at the repository's root",
    );
    expect(write.input.prompt).toContain("**Never create a second lockfile**");
    expect(write.input.prompt).toContain("**Never loosen the configuration**");
    expect(write.input.prompt).toContain("**Patch and minor only.**");
    expect(write.input.prompt).toContain(
      "**A `0.x` package takes patches only**",
    );
    expect(write.input.prompt).toContain("**No prerelease**");
    expect(write.input.prompt).toContain("**no deprecated version**");
    expect(write.input.prompt).toContain(
      "**Leave alone what is pinned on purpose**",
    );
    expect(write.input.prompt).toContain(
      "Never push directly to the default branch, never merge the default branch into your branch, never open a pull request",
    );
  });

  it("runs a duplicate of work-loose-quests on the run's b/<job> branch, like the built-in (#Q5830)", async ({
    expect,
  }) => {
    await w.repos.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
    const copy = await w.prompts.duplicatePrompt.run(
      {
        params: { projectId: w.projectId, name: "work-loose-quests" },
        body: { name: "my-loose-quests" },
      },
      { user: w.owner },
    );
    expect(copy.builtin).toBe(false);
    expect(copy.branch).toBe("batch");
    // A duplicate of the duplicate keeps it too.
    const again = await w.prompts.duplicatePrompt.run(
      {
        params: { projectId: w.projectId, name: "my-loose-quests" },
        body: { name: "my-loose-quests-2" },
      },
      { user: w.owner },
    );
    expect(again.branch).toBe("batch");

    const out = await run(w, "my-loose-quests-2");
    const job = await w.repos.jobs.getOne({ where: { id: { eq: out.jobId } } });
    expect(job.input).toMatchObject({
      source: { mode: "write", branch: `b/${job.id.slice(0, 8)}` },
    });
    expect(job.input.prompt).not.toContain("scratch/job-");

    // A prompt duplicated from a built-in with no batch branch has none.
    const plain = await w.prompts.duplicatePrompt.run(
      {
        params: { projectId: w.projectId, name: "security-check" },
        body: { name: "my-security-check" },
      },
      { user: w.owner },
    );
    expect(plain.branch).toBeUndefined();
  });

  it("runs a custom prompt under Lore's preamble, on the model asked", async ({
    expect,
  }) => {
    await w.prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "notes",
          text: "List the open quests of area web.",
          source: "none",
        },
      },
      { user: w.owner },
    );
    const out = await run(w, "notes", { model: "sonnet" });
    const job = await w.repos.jobs.getOne({ where: { id: { eq: out.jobId } } });
    expect(job.input).toMatchObject({ agent: "claude", model: "sonnet" });
    expect(job.input.prompt).toContain("## Where things are");
    expect(job.input.prompt).toContain("List the open quests of area web.");
    await expect(run(w, "work-quest")).rejects.toThrow("quest");
  });

  it("lists the project's Agent hosts with their agents and tools", async ({
    expect,
  }) => {
    const { items } = await w.alepha
      .inject(AgentHostController)
      .listProjectAgentHosts.run(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      slug: "agent-1",
      status: "available",
      agents: ["claude"],
    });
    expect(items[0]?.tools.map((tool) => tool.name)).toEqual(["claude", "git"]);
  });

  it("refuses prompt_run and every prompt write called with a job's own key: a job never starts a job", async ({
    expect,
  }) => {
    const first = await run(w, "security-check");
    const row = await w.repos.jobs.getOne({
      where: { id: { eq: first.jobId } },
    });
    const spec = await w.alepha.inject(HostJobService).spec(row, w.baseUrl);
    const answer = await mcp(w, String(spec.key), "prompt_run", {
      project: w.projectId,
      name: "security-check",
    });
    expect(JSON.stringify(answer)).toContain(
      "An agent job cannot manage or run prompts",
    );
    const write = await mcp(w, String(spec.key), "prompt_update", {
      project: w.projectId,
      name: "security-check",
      on: "hourly",
    });
    expect(JSON.stringify(write)).toContain(
      "An agent job cannot manage or run prompts",
    );
    expect(
      await w.repos.jobs.findMany({ where: { kind: { eq: "agent" } } }),
    ).toHaveLength(1);
  });
  it("refuses job_poke called with a job's own key: a job never drives a job (#Q4456)", async ({
    expect,
  }) => {
    const first = await run(w, "security-check");
    const row = await w.repos.jobs.getOne({
      where: { id: { eq: first.jobId } },
    });
    const spec = await w.alepha.inject(HostJobService).spec(row, w.baseUrl);
    const answer = await mcp(w, String(spec.key), "job_poke", {
      id: first.jobId,
    });
    expect(JSON.stringify(answer)).toContain("An agent job cannot poke a job");
  });

  it("refuses artifact_delete called with a job's own key, whatever its member's rank (#Q6452)", async ({
    expect,
  }) => {
    await w.repos.artifacts.create({
      projectId: w.projectId,
      app: "web",
      tag: "1.2.3",
      runtime: "node",
      format: "image",
      reference: "ghcr.io/acme/web:1.2.3",
      sha256: "a".repeat(64),
    });
    const first = await run(w, "security-check");
    const row = await w.repos.jobs.getOne({
      where: { id: { eq: first.jobId } },
    });
    const spec = await w.alepha.inject(HostJobService).spec(row, w.baseUrl);
    const answer = await mcp(w, String(spec.key), "artifact_delete", {
      project: w.projectId,
      app: "web",
      tag: "1.2.3",
      confirm: true,
    });
    expect(JSON.stringify(answer)).toContain(
      "An agent job cannot delete a build",
    );
    expect(await w.repos.artifacts.findMany({})).toHaveLength(1);
  });

  it("refuses agent_run called with a job's own key: a job never starts a job (#Q4674)", async ({
    expect,
  }) => {
    const first = await run(w, "security-check");
    const row = await w.repos.jobs.getOne({
      where: { id: { eq: first.jobId } },
    });
    const spec = await w.alepha.inject(HostJobService).spec(row, w.baseUrl);
    const answer = await mcp(w, String(spec.key), "agent_run", {
      project: w.projectId,
      text: "Start another job.",
    });
    expect(JSON.stringify(answer)).toContain(
      "An agent job cannot run an agent",
    );
    expect(
      await w.repos.jobs.findMany({ where: { kind: { eq: "agent" } } }),
    ).toHaveLength(1);
  });

  it("runs prompt_run (review-epic on a draft epic with quests) over POST /mcp with no runtime violations and well under the 60-query ceiling (#Q5391)", async ({
    expect,
  }) => {
    const project = await w.repos.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const epic = await createTestEpic(w.alepha, project, {
      status: "draft",
      title: "Draft plan to review",
    });
    await createTestQuest(w.alepha, project, {
      epicId: epic.id,
      title: "First quest",
    });
    await createTestQuest(w.alepha, project, {
      epicId: epic.id,
      title: "Second quest",
    });
    const { token } = await w.alepha
      .inject(ApiKeyController)
      .createApiKey.run({ body: { name: "owner-mcp" } }, { user: w.owner });

    // Lower db.too-many-queries ceiling from 60 to 42 to prove substantial
    // headroom: 40, plus the reads of the running bot's project override
    // (#E240) and of its memory (#Q5993).
    w.alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.too-many-queries": { ...current["db.too-many-queries"], limit: 42 },
    }));
    w.violations.clear();

    const answer = await mcp(w, token, "prompt_run", {
      project: w.projectId,
      name: "review-epic",
      set: [`epic=${epic.number}`],
    });
    expect(answer.error).toBeUndefined();
    expect(answer.result?.isError).not.toBe(true);
    w.violations.expectNone();
  });

  describe("a prompt with an option that needs a confirmation (#Q6102)", () => {
    const shipIt = (over: Record<string, unknown> = {}) =>
      w.prompts.createPrompt.run(
        {
          params: { projectId: w.projectId },
          body: {
            name: "ship",
            text: "Release {{release.tag}} as {{mode.value}}.",
            source: "none",
            pipeline: "release",
            args: [
              { name: "release", type: "release", accepts: ["open"] },
              {
                name: "mode",
                type: "choice",
                accepts: ["dry-run", "real"],
                confirm: ["real"],
              },
            ],
            ...over,
          } as never,
        },
        { user: w.owner },
      );
    const release = async () => {
      await w.alepha.inject(ReleaseController).createRelease.run(
        {
          params: { projectId: w.projectId },
          body: { tag: "0.2.0", title: "Two" },
        } as never,
        { user: w.owner },
      );
    };
    const jobOf = async (id: string | undefined) =>
      w.repos.jobs.getOne({ where: { id: { eq: id } } });

    it("refuses the option without confirm, naming the release, and marks what each run may do on its key", async ({
      expect,
    }) => {
      await release();
      await shipIt();
      const args = (mode: string) => ({ release: "0.2.0", mode });
      await expect(run(w, "ship", { args: args("real") })).rejects.toThrow(
        /mode=real on .*0\.2\.0.* needs a confirmation/,
      );
      expect(await w.repos.jobs.findMany({})).toHaveLength(0);

      const dry = await jobOf(
        (await run(w, "ship", { args: args("dry-run") })).jobId,
      );
      expect(dry.input.key).toMatchObject({
        rehearsal: true,
        pipeline: {
          slug: "release",
          inputs: { mode: "dry-run", release: "0.2.0" },
          unconfirmed: ["mode"],
        },
      });
      const real = await jobOf(
        (await run(w, "ship", { args: args("real"), confirm: true })).jobId,
      );
      expect(real.input.key?.rehearsal).toBeUndefined();
      expect(real.input.key?.pipeline).toMatchObject({
        inputs: { mode: "real" },
        unconfirmed: [],
      });
    });

    it("refuses a dry run's keys every publishing call, with the owner's own rank behind them", async ({
      expect,
    }) => {
      await release();
      await shipIt();
      const { jobId } = await run(w, "ship", {
        args: { release: "0.2.0", mode: "dry-run" },
      });
      const job = await jobOf(jobId);
      const spec = await w.alepha.inject(HostJobService).spec(job, w.baseUrl);
      const token = String(spec.key);
      const read = await mcp(w, token, "release_list", {
        project: w.projectId,
      });
      expect(JSON.stringify(read)).toContain("0.2.0");
      for (const [name, args] of [
        ["release_publish", { tag: "0.2.0" }],
        ["release_update", { tag: "0.2.0", title: "Mine" }],
      ] as const) {
        const answer = await mcp(w, token, name, {
          project: w.projectId,
          ...args,
        });
        expect(
          Boolean(answer.error) || answer.result?.isError === true,
          `${name}: ${JSON.stringify(answer)}`,
        ).toBe(true);
        expect(JSON.stringify(answer)).toMatch(/permission|forbidden/i);
      }
      expect(JobKeyService.REHEARSAL_PERMISSIONS).not.toContain(
        "release:manage",
      );
      expect(
        RunKeyService.REHEARSAL_PERMISSIONS.every((it) => it.endsWith(":read")),
      ).toBe(true);
    });

    it("refuses a member without ci:run or release:manage before any job starts", async ({
      expect,
    }) => {
      await release();
      await shipIt();
      const member = await w.addOperator();
      const start = (mode: string) =>
        w.prompts.runPrompt.run(
          {
            params: { projectId: w.projectId, name: "ship" },
            body: { args: { release: "0.2.0", mode }, confirm: true },
          },
          { user: member },
        );
      await expect(start("dry-run")).rejects.toThrow("ci:run");
      await w.prompts.updatePrompt.run(
        {
          params: { projectId: w.projectId, name: "ship" },
          body: { pipeline: null },
        },
        { user: w.owner },
      );
      await expect(start("real")).rejects.toThrow("release:manage");
      expect(await w.repos.jobs.findMany({})).toHaveLength(0);
    });

    it("never takes the option from a trigger, stored or filled in", async ({
      expect,
    }) => {
      await shipIt({
        text: "Ship as {{mode.value}}.",
        args: [
          {
            name: "mode",
            type: "choice",
            accepts: ["dry-run", "real"],
            confirm: ["real"],
          },
        ],
      });
      await expect(
        w.prompts.updatePrompt.run(
          {
            params: { projectId: w.projectId, name: "ship" },
            body: { on: "hourly", argValues: { mode: "real" } },
          },
          { user: w.owner },
        ),
      ).rejects.toThrow("needs a member's confirmation");
      await w.prompts.updatePrompt.run(
        {
          params: { projectId: w.projectId, name: "ship" },
          body: { on: "hourly" },
        },
        { user: w.owner },
      );
      const row = await w.repos.prompts.getOne({
        where: { name: { eq: "ship" } },
      });
      const triggers = w.alepha.inject(PromptTriggers);
      const refused = await triggers.runTriggered(
        row,
        { kind: "schedule" },
        { mode: "real" },
      );
      expect(refused.jobId).toBeUndefined();
      expect(refused.skipped).toContain("cannot take mode=real");
      const taken = await triggers.runTriggered(row, { kind: "schedule" }, {});
      expect((await jobOf(taken.jobId)).input.key?.rehearsal).toBe(true);
    });

    it("writes and confirms the option over MCP, as real! and confirm", async ({
      expect,
    }) => {
      const { token } = await w.alepha
        .inject(ApiKeyController)
        .createApiKey.run({ body: { name: "cli" } }, { user: w.owner });
      const made = await mcp(w, token, "prompt_create", {
        project: w.projectId,
        name: "ship",
        text: "Ship as {{mode.value}}.",
        args: ["mode:choice:dry-run|real!"],
        source: "none",
        pipeline: "release",
      });
      expect(made.result?.isError).not.toBe(true);
      const prompt = JSON.parse(made.result?.content?.[0]?.text ?? "{}");
      expect(prompt).toMatchObject({
        pipeline: "release",
        args: [{ accepts: ["dry-run", "real"], confirm: ["real"] }],
      });
      const start = (more: object) =>
        mcp(w, token, "prompt_run", {
          project: w.projectId,
          name: "ship",
          set: ["mode=real"],
          ...more,
        });
      expect(JSON.stringify(await start({}))).toContain("needs a confirmation");
      expect(JSON.stringify(await start({ confirm: true }))).toContain("jobId");
    });
  });
});
