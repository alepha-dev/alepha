import { HostJobController, HostJobService } from "@lore/core/api";
import { ApiKeyController } from "alepha/api/keys";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A list of jobs reads neither their prompts nor their replies (#Q5889):
 * each runs to 128 KB, and presenting a page of them blocked the loop past
 * 200 ms. `job_get` reads one job whole.
 */
describe("job lists without prompts and replies", () => {
  let w: AutomationWorld;
  beforeEach(async () => {
    w = await automationWorld();
  });
  afterEach(async () => {
    await w.stop();
  });

  const prompt = `PROMPT-${"p".repeat(30 * 1024)}`;
  const reply = `REPLY-${"r".repeat(30 * 1024)}`;
  const startJob = async (status: "running" | "succeeded") => {
    const job = await w.alepha.inject(HostJobService).start({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      input: { prompt, timeoutSeconds: 900, hostLogin: true },
      startedBy: w.owner.id,
    });
    await w.repos.jobs.updateById(job.id, {
      status,
      ...(status === "succeeded"
        ? { endedAt: new Date().toISOString(), result: reply }
        : {}),
    });
    return job;
  };

  it("lists jobs with large prompts and replies through job_list and the brief action, with neither, and filters status in the query", async ({
    expect,
  }) => {
    const done = await startJob("succeeded");
    const running = await startJob("running");

    const list = w.alepha.inject(HostJobController).listProjectJobs;
    const brief = await list.run(
      { params: { projectId: w.projectId }, query: { brief: true } },
      { user: w.owner },
    );
    expect(brief.items.map((it) => it.id).sort()).toEqual(
      [done.id, running.id].sort(),
    );
    const briefText = JSON.stringify(brief);
    expect(briefText).not.toContain("PROMPT-");
    expect(briefText).not.toContain("REPLY-");

    const onlyDone = await list.run(
      {
        params: { projectId: w.projectId },
        query: { brief: true, status: "succeeded", limit: 1 },
      },
      { user: w.owner },
    );
    expect(onlyDone.items.map((it) => it.id)).toEqual([done.id]);

    // The jobs named only, for a card's rows (#Q5992).
    const named = await list.run(
      {
        params: { projectId: w.projectId },
        query: { brief: true, ids: `${running.id}, not-a-job` },
      },
      { user: w.owner },
    );
    expect(named.items.map((it) => it.id)).toEqual([running.id]);
    const none = await list.run(
      { params: { projectId: w.projectId }, query: { ids: "not-a-job" } },
      { user: w.owner },
    );
    expect(none.items).toEqual([]);

    const token = (
      await w.alepha
        .inject(ApiKeyController)
        .createApiKey.fetch({ body: { name: "job list" } }, { user: w.owner })
    ).data.token;
    const answer = await w.mcp(token, "job_list", { project: w.projectId });
    const text = JSON.stringify(answer);
    expect(answer.result?.isError).toBeFalsy();
    expect(text).toContain(done.id);
    expect(text).toContain(running.id);
    expect(text).not.toContain("PROMPT-");
    expect(text).not.toContain("REPLY-");

    const filtered = await w.mcp(token, "job_list", {
      project: w.projectId,
      status: "succeeded",
      limit: 1,
    });
    const filteredText = JSON.stringify(filtered);
    expect(filteredText).toContain(done.id);
    expect(filteredText).not.toContain(running.id);

    // job_get still reads the job whole.
    const whole = await w.mcp(token, "job_get", { id: done.id });
    const wholeText = JSON.stringify(whole);
    expect(wholeText).toContain("PROMPT-");
    expect(wholeText).toContain("REPLY-");
  });
});
