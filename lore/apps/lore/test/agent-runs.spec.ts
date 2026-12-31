import { createTestMember } from "@lore/core/testing";
import { setTestRunners } from "@lore/core/testing/machines";
import { AgentRunController } from "@lore/prompts/api";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Free text on the Agent host (#Q4674): the same agent job a prompt's run
 * starts, with the words as given, gated on prompt:manage and machine:update,
 * read-only at a ref, and continued like a prompt's run.
 */
describe("agent runs", () => {
  let w: AutomationWorld;
  let runs: AgentRunController;
  beforeEach(async () => {
    w = await automationWorld();
    runs = w.alepha.inject(AgentRunController);
  });
  afterEach(async () => {
    await w.stop();
  });

  const run = (
    body: Record<string, unknown>,
    user: UserAccountToken = w.owner,
  ) =>
    runs.runAgent.run(
      { params: { projectId: w.projectId }, body: body as never },
      { user },
    );
  const job = (id: string) =>
    w.repos.jobs.getOne({ where: { id: { eq: id } } });
  const sessionStarted = (jobId: string) =>
    w.repos.logs.create({
      jobId,
      stream: "stdout",
      offset: 0,
      data: `${JSON.stringify({ type: "system", subtype: "init", model: "claude-opus-5-5", cwd: "/w" })}\n`,
    });

  it("starts an agent job running the text as given, with its page and a session of its own", async ({
    expect,
  }) => {
    const out = await run({
      text: "Read the cart module and list its dead exports.",
      timeout: 1800,
    });
    expect(out.roomId).toBeTruthy();
    expect(out.url).toMatch(new RegExp(`/sessions/${out.roomId}$`));
    const row = await job(out.jobId);
    expect(row).toMatchObject({
      kind: "agent",
      startedBy: w.owner.id,
      subjectType: "agent-run",
    });
    expect(row.prompt).toBeUndefined();
    expect(row.input).toMatchObject({
      // No repository here: nothing to read, and never anything to write.
      source: { mode: "none" },
      lane: "read",
      timeoutSeconds: 1800,
      workspace: `job-${row.id.slice(0, 8)}`,
    });
    expect(row.input.prompt).toContain(
      "Read the cart module and list its dead exports.",
    );
    expect(row.input.prompt).toContain("## Where things are");
    expect(row.input.session?.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("gives the job the idle window it names, and a continued run the one it continues (#Q4718)", async ({
    expect,
  }) => {
    const plain = await job((await run({ text: "Audit." })).jobId);
    expect(plain.input.idleSeconds).toBeUndefined();
    await w.repos.jobs.updateById(plain.id, { status: "succeeded" });

    const first = await job(
      (await run({ text: "Run the long build.", idle: 3600 })).jobId,
    );
    expect(first.input.idleSeconds).toBe(3600);
    await sessionStarted(first.id);
    await w.repos.jobs.updateById(first.id, { status: "timed_out" });
    const next = await job(
      (await run({ text: "Go on.", continue: first.id })).jobId,
    );
    expect(next.input.idleSeconds).toBe(3600);
    await expect(run({ text: "Quick.", idle: 30 })).rejects.toThrow();
  });

  it("reads the repository at the ref it names, never writing", async ({
    expect,
  }) => {
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
    const plain = await job((await run({ text: "Summarise main." })).jobId);
    expect(plain.input.source).toEqual({ mode: "read" });
    const atRef = await job(
      (await run({ text: "Review it.", ref: "pull/12/head" })).jobId,
    );
    expect(atRef.input.source).toEqual({ mode: "read", ref: "pull/12/head" });
    expect(atRef.input.lane).toBe("read");
  });

  it("asks prompt:manage and machine:update, and refuses a member who has them not", async ({
    expect,
  }) => {
    const p = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const user = await w.entities.users.create({});
    await createTestMember(w.alepha, p, user.id, { rank: "member" });
    const member: UserAccountToken = { id: user.id, roles: ["user"] };
    await expect(run({ text: "Anything." }, member)).rejects.toThrow();
    expect(await w.repos.jobs.findMany({})).toHaveLength(0);
  });

  it("continues a free-text run that ended unfinished, in its workspace and session, and nothing else", async ({
    expect,
  }) => {
    const first = await job((await run({ text: "Start the audit." })).jobId);
    await sessionStarted(first.id);
    await expect(run({ text: "Go on.", continue: first.id })).rejects.toThrow(
      "has not ended",
    );
    await w.repos.jobs.updateById(first.id, { status: "timed_out" });

    const next = await job(
      (await run({ text: "Go on where you stopped.", continue: first.id }))
        .jobId,
    );
    expect(next.id).not.toBe(first.id);
    expect(next.machineId).toBe(first.machineId);
    expect(next.input.workspace).toBe(first.input.workspace);
    expect(next.input.session).toEqual({
      id: first.input.session?.id,
      resume: true,
    });
    expect(next.input.prompt).toContain("Go on where you stopped.");

    // A prompt's run is continued by lore prompt run, not here.
    await w.repos.jobs.updateById(next.id, {
      status: "failed",
      subjectType: "prompt",
    });
    await expect(run({ text: "Again.", continue: next.id })).rejects.toThrow(
      "is not a free-text run",
    );
  });

  it("runs and continues explicit host-login agents and refuses agent + agentAccount together (#Q4879)", async ({
    expect,
  }) => {
    await setTestRunners(w.alepha, w.machineId, {
      user: "bay-agent",
      tools: [
        {
          name: "antigravity",
          kind: "agent",
          found: true,
          version: "1.5.27",
          signedIn: true,
          models: [{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }],
        },
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2.1.332",
          signedIn: true,
        },
      ],
    });
    await expect(
      run({ text: "Check", agent: "antigravity", agentAccount: "team" }),
    ).rejects.toThrow("not both");

    const first = await job(
      (
        await run({
          text: "Start check",
          agent: "antigravity",
          model: "gemini-4-neon-high",
        })
      ).jobId,
    );
    expect(first.input.agent).toBe("antigravity");
    expect(first.input.hostLogin).toBe(true);
    expect(first.input.agentAccount).toBeUndefined();
    expect(first.input.model).toBe("gemini-4-neon-high");
    expect(first.input.session?.id).toBeTruthy();

    await w.repos.jobs.updateById(first.id, { status: "failed" });
    const continued = await job(
      (await run({ text: "Finish it", continue: first.id })).jobId,
    );
    expect(continued.input.agent).toBe("antigravity");
    expect(continued.input.hostLogin).toBe(true);
    expect(continued.input.agentAccount).toBeUndefined();
  });
});
