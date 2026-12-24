import { HostJobController, HostJobService } from "@lore/core/api";
import { ApiKeyController } from "alepha/api/keys";
import { sql } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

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

  it("answers a brief list as the whole one without the two texts, and reads neither from the database (#Q6318)", async ({
    expect,
  }) => {
    await startJob("succeeded");
    await startJob("running");
    // A job whose prompt was pruned has nothing to leave out.
    const pruned = await startJob("succeeded");
    await w.repos.jobs.updateById(pruned.id, {
      input: { timeoutSeconds: 60, about: { title: "Pruned", errors: 2 } },
    });

    const columns: Array<string[] | undefined> = [];
    w.alepha.events.on("repository:read:before", ({ tableName, query }) => {
      if (tableName === "host_jobs") columns.push(query.columns);
    });
    const list = async (query: { brief?: boolean; excludeChat?: boolean }) =>
      (
        await w.alepha
          .inject(HostJobController)
          .listProjectJobs.run(
            { params: { projectId: w.projectId }, query },
            { user: w.owner },
          )
      ).items;

    const brief = await list({ brief: true, excludeChat: true });
    expect(columns.length).toBeGreaterThan(0);
    for (const read of columns) {
      expect(read).toBeDefined();
      expect(read).not.toContain("input");
      expect(read).not.toContain("result");
    }

    const whole = await list({});
    expect(whole.filter((it) => it.input.prompt === prompt)).toHaveLength(2);
    expect(whole.filter((it) => it.result === reply)).toHaveLength(2);
    expect(brief).toEqual(
      whole.map(({ result: _result, input, ...job }) => {
        const { prompt: _prompt, ...rest } = input;
        return { ...job, input: rest };
      }),
    );
  });

  it.skipIf(!onPostgres)(
    "lists a job whose input was stored as a JSON string of the object (#Q6318)",
    async ({ expect }) => {
      const odd = await startJob("succeeded");
      const plain = await startJob("succeeded");
      await w.repos.jobs.query(
        sql`UPDATE host_jobs SET input = to_jsonb(CAST(input AS TEXT)) WHERE id = ${odd.id}`,
      );
      const { items } = await w.alepha
        .inject(HostJobController)
        .listProjectJobs.run(
          { params: { projectId: w.projectId }, query: { brief: true } },
          { user: w.owner },
        );
      expect(items.map((it) => it.id).sort()).toEqual(
        [odd.id, plain.id].sort(),
      );
      for (const item of items) {
        expect(item.input).toEqual({ timeoutSeconds: 900, hostLogin: true });
      }
    },
  );
});
