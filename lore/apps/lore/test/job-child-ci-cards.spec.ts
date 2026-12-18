import {
  CiRunController,
  codeCiJobs,
  codeCiRuns,
  codeRepositories,
} from "@lore/build/api";
import { ChatAssistantController } from "@lore/chat/api";
import {
  AgentAccountService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { setTestRunners } from "@lore/core/testing/machines";
import { PromptController } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Inline child `kind: "ci"` step cards API & sidebar isolation (#E236, #Q5599):
 * - `CiRunController.listChildCiRuns` returns child CI runs (`parentJobId` set)
 *   enriched with `repoSlug` and jobs, ordered chronologically.
 * - `kind: "ci"` host jobs are excluded from `listAssistantConversations(agentId: "job")`.
 */
describe("Child CI runs for Job Agent Sessions (#E236, #Q5599)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-job-child-ci-cards-0123456789",
    });
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "build" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2",
          messages: true,
        },
      ],
    });
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        agent: "claude",
        kind: "subscription",
        name: "Work Claude",
        secret: "sk-ant-oat01-test-key-0123456789",
      },
      w.owner,
    );
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  it("lists child CI runs with repoSlug & jobs by parentJobIds and excludes kind: ci jobs from Agents sidebar", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const assistant = w.alepha.inject(ChatAssistantController);
    const ciRuns = w.alepha.inject(CiRunController);

    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "run-checks",
          title: "Run checks",
          text: "Run CI checks.",
          source: "none",
        },
      },
      { user: w.owner },
    );
    const parentRun = await prompts.runPrompt.run(
      {
        params: { projectId: w.projectId, name: "run-checks" },
        body: {},
      },
      { user: w.owner },
    );
    const parentJobId = parentRun.jobId!;

    // Create a Lore git repo + a child `kind: "ci"` host job + `code_ci_runs` row.
    const repoRepo =
      w.alepha.inject(CiRunController)["orchestrator"]["repositories"];
    const runsRepo = w.alepha.inject(CiRunController)["orchestrator"]["runs"];
    const ciJobsRepo =
      w.alepha.inject(CiRunController)["orchestrator"]["ciJobs"];
    // Ensure entity imports stay referenced for type clarity.
    expect(codeRepositories.name).toBe("code_repositories");
    expect(codeCiRuns.name).toBe("code_ci_runs");
    expect(codeCiJobs.name).toBe("code_ci_jobs");

    const repo = await repoRepo.create({
      projectId: w.projectId,
      slug: "backend",
      defaultBranch: "main",
      backendRef: "backend-repo-1",
    });

    const ciHostJob = await w.repos.jobs.create({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "ci",
      status: "succeeded",
      parentJobId,
      queuedAt: "2026-12-18T12:00:00.000Z",
      input: {
        lane: "write",
        timeoutSeconds: 600,
      },
    });

    const ciRunRow = await runsRepo.create({
      projectId: w.projectId,
      repositoryId: repo.id,
      runNumber: 7,
      pipelineSlug: "verify",
      pipelineName: "Verify",
      event: "child",
      ref: "lore/job-test",
      sha: "a".repeat(40),
      parentJobId,
      snapshot: {
        test: {
          name: "Test",
          steps: [{ name: "Test", run: "yarn test" }],
        },
      },
      status: "succeeded",
      startedAt: "2026-12-18T12:00:00.000Z",
      endedAt: "2026-12-18T12:00:25.000Z",
    });

    await ciJobsRepo.create({
      runId: ciRunRow.id,
      jobKey: "test",
      name: "Test",
      status: "succeeded",
      machineId: w.machineId,
      hostJobId: ciHostJob.id,
      startedAt: "2026-12-18T12:00:00.000Z",
      endedAt: "2026-12-18T12:00:25.000Z",
      exitCode: 0,
    });

    const listed = await ciRuns.listChildCiRuns.run(
      {
        params: { projectId: w.projectId },
        query: { parentJobIds: parentJobId },
      },
      { user: w.owner },
    );
    expect(listed.runs).toHaveLength(1);
    expect(listed.runs[0]?.id).toBe(ciRunRow.id);
    expect(listed.runs[0]?.repoSlug).toBe("backend");
    expect(listed.runs[0]?.pipelineName).toBe("Verify");
    expect(listed.runs[0]?.runNumber).toBe(7);
    expect(listed.runs[0]?.jobs).toHaveLength(1);
    expect(listed.runs[0]?.jobs[0]?.hostJobId).toBe(ciHostJob.id);

    // Even if a stray room ever referenced a `kind: "ci"` host job, Agents sidebar excludes it.
    await w.repos.chatRooms.create({
      projectId: w.projectId,
      name: `job-${ciHostJob.id}`,
      private: true,
      agent: "job",
      hostJobId: ciHostJob.id,
    });
    const jobConvs = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: { agentId: "job" } },
      { user: w.owner },
    );
    expect(jobConvs.items.map((c) => c.hostJobId)).toEqual([parentJobId]);
  });
});
