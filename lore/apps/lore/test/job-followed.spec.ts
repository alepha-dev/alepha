import { HostJobController, HostJobs } from "@lore/core/api";
import { ackMachineCommand, endTestJob } from "@lore/core/testing/machines";
import { PromptController } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * What the job card of an MCP host follows a job with (#Q6825, #E275): the
 * page a prompt's run answers, and the job its session went on in.
 */
describe("a job followed from where it was started (#Q6825)", () => {
  let w: AutomationWorld;
  let prompts: PromptController;
  let jobs: HostJobController;

  beforeEach(async () => {
    w = await automationWorld({ PUBLIC_URL: "https://lore.example.app" });
    prompts = w.alepha.inject(PromptController);
    jobs = w.alepha.inject(HostJobController);
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: { name: "sweep", text: "Sweep the inbox." } as never,
      },
      { user: w.owner },
    );
  });

  afterEach(async () => {
    await w.stop();
  });

  const run = (body: Record<string, unknown> = {}) =>
    prompts.runPrompt.run(
      {
        params: { projectId: w.projectId, name: "sweep" },
        body: body as never,
      },
      { user: w.owner },
    );
  const get = (jobId: string) =>
    jobs.getJob.run({ params: { jobId } }, { user: w.owner });
  const end = async (jobId: string, exitCode: number) => {
    const job = await w.repos.jobs.getOne({ where: { id: { eq: jobId } } });
    await ackMachineCommand(w.alepha, job.machineId!, {
      id: job.commandId!,
      status: "running",
    });
    await endTestJob(w.alepha, job.machineId!, job.commandId!, {
      status: exitCode === 0 ? "done" : "failed",
      exitCode,
    });
  };

  it("answers the page of the run that started, and the running job's for one that waits behind it", async ({
    expect,
  }) => {
    const first = await run();
    expect(first.roomId).toBeDefined();
    expect(first.url).toMatch(
      new RegExp(
        `^https://lore\\.example\\.app/[^/]+/sessions/${first.roomId}$`,
      ),
    );

    const second = await run();
    expect(second.queuedBehind).toBe(first.jobId);
    expect(second.url).toMatch(
      new RegExp(`^https://lore\\.example\\.app/[^/]+/jobs/${first.jobId}$`),
    );
  });

  it("names the job its session went on in, on one ended job's read only", async ({
    expect,
  }) => {
    const first = (await run()).jobId!;
    expect((await get(first)).latestJobId).toBeUndefined();
    await end(first, 1);
    expect((await get(first)).status).toBe("failed");
    expect((await get(first)).latestJobId).toBeUndefined();

    const second = (await run({ continue: first })).jobId!;
    expect((await get(first)).latestJobId).toBe(second);
    expect((await get(second)).latestJobId).toBeUndefined();

    const { items } = await jobs.listProjectJobs.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(items.map((it) => it.id).sort()).toEqual([first, second].sort());
    expect(items.some((it) => "latestJobId" in it)).toBe(false);
  });

  it("says nothing of a job the reader may not read", async ({ expect }) => {
    const first = (await run()).jobId!;
    await end(first, 1);
    const second = (await run({ continue: first })).jobId!;
    w.alepha.inject(HostJobs).registerVisibilityGuard({
      canRead: async (job) => job.id !== second,
    });
    expect((await get(first)).latestJobId).toBeUndefined();
  });
});
