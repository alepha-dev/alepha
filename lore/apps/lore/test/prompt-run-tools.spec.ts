import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostJobService, MachineCommandTransport } from "@lore/core/api";
import { hostJobs, projects } from "@lore/core/schemas";
import {
  ConnectedMachineTransport,
  createTestMachine,
} from "@lore/core/testing/machines";
import { createTestEpic, createTestQuest } from "@lore/plan/testing";
import { AgentHostController, PromptController } from "@lore/prompts/api";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { ApiKeyController } from "alepha/api/keys";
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
  return {
    alepha,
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

  it("reviews a pull request as a read job at its head, the author checked unless a member trusts it, and fixes on its branch (#Q4251)", async ({
    expect,
  }) => {
    await w.repos.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
    const review = await run(w, "review-pr", { args: { pullRequest: "42" } });
    const read = await w.repos.jobs.getOne({
      where: { id: { eq: review.jobId } },
    });
    expect(read.input).toMatchObject({
      workspace: "pr-42",
      source: {
        mode: "read",
        ref: "pull/42/head",
        trust: "pr-author-writes",
      },
    });
    // A prompt's run (#Q4275): its subject is the prompt, its arg the pull
    // request, its cause a member by hand.
    expect(read).toMatchObject({
      subjectType: "prompt",
      subjectId: "review-pr",
      prompt: "review-pr",
      args: [{ name: "pullRequest", type: "pullRequest", value: "42" }],
      cause: { kind: "hand" },
    });
    expect(read.input.prompt).toContain(
      "Review pull request #42 of the Lore project",
    );
    expect(read.input.prompt).toContain("https://github.com/acme/web/pull/42");
    expect(read.input.prompt).toContain("gh pr review 42");

    // A member's trust sends none: the host asks nothing of GitHub.
    const trusted = await run(w, "review-pr", {
      args: { pullRequest: "43" },
      trust: true,
    });
    const trustedJob = await w.repos.jobs.getOne({
      where: { id: { eq: trusted.jobId } },
    });
    expect(trustedJob.input.source).toEqual({
      mode: "read",
      ref: "pull/43/head",
    });

    // Review and fix: a write job whose branch Bay asks GitHub for.
    const fix = await run(w, "review-pr", {
      args: { pullRequest: "44" },
      fix: true,
    });
    const fixJob = await w.repos.jobs.getOne({
      where: { id: { eq: fix.jobId } },
    });
    expect(fixJob.input.source).toEqual({
      mode: "write",
      ref: "pull/44/head",
      trust: "pr-author-writes",
    });

    await expect(run(w, "review-pr")).rejects.toThrow("pullRequest");
  });

  it("checks the dependencies as a read job, and updates them as a write job on a branch Lore names (#Q4252)", async ({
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
    expect(read.input.prompt).toContain("One quest per real vulnerability");

    const update = await run(w, "dependency-update");
    const write = await w.repos.jobs.getOne({
      where: { id: { eq: update.jobId } },
    });
    const name = `job-${write.id.slice(0, 8)}`;
    expect(write.input).toMatchObject({
      workspace: name,
      source: { mode: "write", branch: `lore/${name}` },
    });
    // No free-text package list (#Q4275): a minor or a patch behind.
    expect(write.input.prompt).not.toContain("## This run's request");
    expect(write.input.prompt).toContain("open a pull request with `gh`");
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
      "Never merge the pull request, never turn on auto-merge",
    );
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

    // Lower db.too-many-queries ceiling from 60 to 40 to prove substantial headroom.
    w.alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.too-many-queries": { ...current["db.too-many-queries"], limit: 40 },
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
});
