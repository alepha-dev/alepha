import {
  AgentHostController,
  AgentJobs,
  type AgentHostRef,
  MachineConsoleService,
  ProjectStatusBarService,
} from "@lore/core/api";
import { createTestMachine, endTestJob } from "@lore/core/testing/machines";
import {
  AgentRunService,
  PromptController,
  PromptRunService,
} from "@lore/prompts/api";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Agent runs and prompts that name no machine (#Q6751, #E274): the account,
 * the agent and the model are settled first, then the job waits in the
 * project's shared queue for a machine that fits it. A named host, a
 * continued run and the hosts lists keep their answers, and say more.
 *
 * Two machines: `agent-1`, the world's, with Claude Code signed in, and
 * `agent-2`, added after it, with Codex and Claude Code signed in, the
 * latter reporting a model `agent-1` has not.
 */
describe("agent runs with no machine named", () => {
  let w: AutomationWorld;
  let second: { id: string };

  beforeEach(async () => {
    w = await automationWorld();
    second = await createTestMachine(w.alepha, {
      slug: "agent-2",
      projectId: w.projectId,
      createdBy: w.owner.id,
      runners: {
        tools: [
          {
            kind: "agent",
            name: "codex",
            found: true,
            signedIn: true,
            version: "1",
          },
          {
            kind: "agent",
            name: "claude",
            found: true,
            signedIn: true,
            version: "2",
            models: [{ id: "lab-model-x" }],
          },
        ],
      },
    });
    // `agent-1` came first, so it goes first when both are free.
    await w.repos.machines.updateById(second.id, {
      createdAt: w.alepha
        .inject(DateTimeProvider)
        .now()
        .add(1, "minute")
        .toISOString(),
    });
  });

  afterEach(async () => {
    await w.stop();
  });

  const row = (id: string | undefined) =>
    w.repos.jobs.getOne({ where: { id: { eq: id as string } } });

  const slugOf = (machineId?: string | null) =>
    machineId === w.hostId
      ? "agent-1"
      : machineId === second.id
        ? "agent-2"
        : undefined;

  const end = async (id: string | undefined, failed = false) => {
    const job = await row(id);
    await endTestJob(
      w.alepha,
      job.machineId!,
      job.commandId!,
      failed ? { status: "failed", reason: "stopped" } : { status: "done" },
    );
  };

  const start = (extra: Record<string, unknown> = {}) =>
    w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Look around.",
      source: { mode: "none" },
      startedBy: w.owner.id,
      subjectType: "manual",
      subjectId: "look",
      ...extra,
    });

  it("starts a run by hand, a triggered one, a scheduled one and a landing one with no machine when none is named", async ({
    expect,
  }) => {
    const runs = w.alepha.inject(PromptRunService);
    for (const cause of [
      undefined,
      { kind: "event" as const, event: "quest.completed" },
      { kind: "schedule" as const },
      { kind: "landing" as const },
    ]) {
      const started = await runs.run(
        w.projectId,
        w.owner,
        "security-check",
        {},
        cause,
      );
      const job = await row(started.jobId);
      // Waited in the shared queue, and the free Auto machine took it.
      expect(job.shared).toBe(true);
      expect(started.machine).toBe(slugOf(job.machineId));
      expect(started.waits).toBeUndefined();
      await end(started.jobId);
    }
  });

  it("settles the agent before the machine: only a machine that reports it takes the run, and one no machine can run is refused with each one's reason", async ({
    expect,
  }) => {
    const codex = await start({ agent: "codex" });
    expect(codex.machineId).toBe(second.id);
    expect(codex.input).toMatchObject({ agent: "codex", hostLogin: true });

    await expect(start({ agent: "antigravity" })).rejects.toThrow(
      /No machine that takes new runs can run Antigravity: .*"agent-1".*"agent-2"/,
    );
  });

  it("keeps a run on the one machine that reports its model", async ({
    expect,
  }) => {
    const started = await w.alepha
      .inject(PromptRunService)
      .run(w.projectId, w.owner, "security-check", { model: "lab-model-x" });
    const job = await row(started.jobId);
    expect(job.input.model).toBe("lab-model-x");
    // The older and idle `agent-1` does not have it.
    expect(slugOf(job.machineId)).toBe("agent-2");
  });

  it("runs a prompt that names a machine on Auto when the run asks for `*` (#Q6755)", async ({
    expect,
  }) => {
    await w.controller.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "security-check" },
        body: { host: "agent-2" },
      },
      { user: w.owner },
    );
    const runs = w.alepha.inject(PromptRunService);
    const pinned = await runs.run(w.projectId, w.owner, "security-check", {});
    expect(slugOf((await row(pinned.jobId)).machineId)).toBe("agent-2");
    await end(pinned.jobId);

    const auto = await runs.run(w.projectId, w.owner, "security-check", {
      host: PromptRunService.AUTO_HOST,
    });
    const job = await row(auto.jobId);
    // It waited in the shared queue, the prompt's machine set aside.
    expect(job.shared).toBe(true);
  });

  it("keeps a named host as it was, refusals included", async ({ expect }) => {
    const named = await start({ host: "agent-1" });
    expect(named.machineId).toBe(w.hostId);
    expect(named.shared).toBeUndefined();
    expect(named.machine).toBe("agent-1");
    await expect(start({ host: "agent-1", agent: "codex" })).rejects.toThrow(
      'Host "agent-1" reports no codex agent: it has claude',
    );
  });

  it("gives a project with no account the first signed-in agent of its Auto machines, then of its Spare ones", async ({
    expect,
  }) => {
    const agents = w.alepha.inject(AgentJobs);
    // Both Auto: the oldest, `agent-1`, signed in to Claude Code.
    expect(await agents.resolve(w.projectId, {})).toMatchObject({
      agent: "claude",
      hostLogin: true,
    });
    expect((await agents.resolve(w.projectId, {})).host).toBeUndefined();
    // `agent-1` Spare: the Auto `agent-2` comes first, signed in to Codex.
    await w.alepha
      .inject(MachineConsoleService)
      .setNewRuns(w.projectId, "agent-1", "spare");
    expect(await agents.resolve(w.projectId, {})).toMatchObject({
      agent: "codex",
      hostLogin: true,
    });
    // Neither takes new runs: a run must name one.
    await w.alepha
      .inject(MachineConsoleService)
      .setNewRuns(w.projectId, "agent-2", "named");
    await w.alepha
      .inject(MachineConsoleService)
      .setNewRuns(w.projectId, "agent-1", "named");
    await expect(agents.resolve(w.projectId, {})).rejects.toThrow(
      "No machine of this project takes new runs",
    );
  });

  it("continues a run on the machine of the run it continues", async ({
    expect,
  }) => {
    const runs = w.alepha.inject(AgentRunService);
    const first = await runs.run(w.projectId, w.owner, {
      text: "Look around.",
    });
    const before = await row(first.jobId);
    expect(slugOf(before.machineId)).toBe("agent-1");
    await end(first.jobId, true);
    // `agent-1` busy with another run: the continued one still waits there.
    await start({ host: "agent-1", lane: "read" });
    const next = await runs.run(w.projectId, w.owner, {
      text: "Go on.",
      continue: first.jobId,
    });
    const after = await row(next.jobId);
    expect(after.machineId).toBe(w.hostId);
    expect(after.shared).toBeFalsy();
  });

  it("lists each host's New runs, free slots and reason for a lane and an agent, and the machine Auto would take or why a run would wait", async ({
    expect,
  }) => {
    const hosts = () =>
      w.alepha
        .inject(AgentHostController)
        .listProjectAgentHosts.run(
          { params: { projectId: w.projectId }, query: { agent: "codex" } },
          { user: w.owner },
        );
    const listed = await hosts();
    const bySlug = new Map(listed.items.map((it) => [it.slug, it]));
    expect(bySlug.get("agent-1")).toMatchObject({ newRuns: "auto" });
    expect(bySlug.get("agent-1")?.refusal).toContain("Codex");
    expect(bySlug.get("agent-2")).toMatchObject({
      newRuns: "auto",
      slots: { free: 1, total: 1 },
    });
    expect(bySlug.get("agent-2")?.refusal).toBeUndefined();
    expect(listed.auto).toEqual({ machine: "agent-2" });

    // `agent-2` busy in the read lane: a Codex run would wait, and says why.
    await start({ agent: "codex", lane: "read" });
    const busy = await hosts();
    expect(busy.items.find((it) => it.slug === "agent-2")?.slots).toEqual({
      free: 0,
      total: 1,
    });
    expect(busy.auto.machine).toBeUndefined();
    expect(busy.auto.waits).toContain("Waits for a free machine");

    // The prompt's list keeps `hosts` for "can I run here", and lists all.
    const prompts = await w.alepha
      .inject(PromptController)
      .listPromptHosts.run(
        { params: { projectId: w.projectId }, query: {} },
        { user: w.owner },
      );
    expect(prompts.hosts).toEqual(["agent-1", "agent-2"]);
    expect(prompts.items.map((it) => [it.host, it.newRuns])).toEqual([
      ["agent-1", "auto"],
      ["agent-2", "auto"],
    ]);
    expect(prompts.auto).toEqual({ machine: "agent-1" });
  });

  it("reads the status bar's host quota from the oldest Auto machine that reports it, then the oldest Spare one", ({
    expect,
  }) => {
    const quota = [{ label: "5h", usedPercent: 40 }];
    const host = (
      slug: string,
      addedAt: string,
      newRuns: "auto" | "spare" | "named",
      agent = "claude",
    ): AgentHostRef => ({
      id: slug,
      slug,
      addedAt,
      newRuns,
      hostAgentQuotas: { [agent]: quota },
    });
    const pick = (hosts: AgentHostRef[], agent?: string) =>
      ProjectStatusBarService.quotaHostOf(hosts, agent)?.host.slug;
    const named = host("named", "2026-01-01T00:00:00Z", "named");
    const spare = host("spare", "2026-01-02T00:00:00Z", "spare");
    const late = host("late", "2026-01-04T00:00:00Z", "auto");
    const early = host("early", "2026-01-03T00:00:00Z", "auto");
    expect(pick([named, spare, late, early], "claude")).toBe("early");
    expect(pick([named, spare], "claude")).toBe("spare");
    expect(pick([named])).toBeUndefined();
    expect(
      pick([host("codex", "2026-01-01T00:00:00Z", "auto", "codex"), spare]),
    ).toBe("codex");
  });
});
