import {
  AccountController,
  AgentJobs,
  ProjectMachineController,
} from "@lore/core/api";
import { createTestMember } from "@lore/core/testing";
import {
  ackMachineCommand,
  createTestMachine,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { createTestEpic, createTestQuest } from "@lore/plan/testing";
import { PromptController, PromptTriggers } from "@lore/prompts/api";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Run a prompt on an Agent machine (#E174, #Q4275): one path by name, a value
 * per arg, the prompt's own source, one run per prompt and arg value, and a
 * job recording the prompt, its args, its cause and the agent's reply.
 */
describe("prompt runs", () => {
  let w: AutomationWorld;
  let prompts: PromptController;
  beforeEach(async () => {
    w = await automationWorld();
    prompts = w.alepha.inject(PromptController);
  });
  afterEach(async () => {
    await w.stop();
  });

  const project = () =>
    w.entities.projects.getOne({ where: { id: { eq: w.projectId } } });
  const run = (
    name: string,
    body: Record<string, unknown> = {},
    user: UserAccountToken = w.owner,
  ) =>
    prompts.runPrompt.run(
      { params: { projectId: w.projectId, name }, body: body as never },
      { user },
    );
  // A run that starts answers its job; none here waits behind another.
  const job = (id: string | undefined) =>
    w.repos.jobs.getOne({ where: { id: { eq: id as string } } });

  it("runs a built-in with its arg, recording the prompt, its args, its cause and a session of its own", async ({
    expect,
  }) => {
    const quest = await createTestQuest(w.alepha, await project(), {
      title: "Fix the cart",
    });
    const out = await run("work-quest", {
      args: { quest: `#Q${quest.shortId}` },
    });
    const row = await job(out.jobId);
    expect(row).toMatchObject({
      kind: "agent",
      startedBy: w.owner.id,
      subjectType: "prompt",
      subjectId: "work-quest",
      prompt: "work-quest",
      args: [
        {
          name: "quest",
          type: "quest",
          value: String(quest.shortId),
          reference: `#Q${quest.shortId}`,
          title: "Fix the cart",
        },
      ],
      cause: { kind: "hand" },
    });
    expect(row.automationId).toBeUndefined();
    expect(row.input).toMatchObject({
      workspace: `q${quest.shortId}`,
      // No repository here, so no code to check out: it changes code all
      // the same, and runs in the write lane (#Q4586).
      source: { mode: "none" },
      lane: "write",
      timeoutSeconds: 14_400,
      key: { questId: quest.shortId },
    });
    expect(row.input.session?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.input.session?.resume).toBeUndefined();
    expect(row.input.prompt).toContain(`Work on quest #Q${quest.shortId}`);
    expect(row.input.prompt).toContain("## Where things are");
    // It opens with the autonomous one-shot rule, above the prompt's own words
    // (#Q4689, #Q5598): members may steer mid-run, but it never stalls waiting.
    const prompt = row.input.prompt ?? "";
    expect(prompt).toContain("Treat this run as autonomous");
    expect(prompt).toContain("Never end on a question");
    expect(prompt.indexOf("Treat this run as autonomous")).toBeLessThan(
      prompt.indexOf("Work on quest"),
    );
  });

  it("refuses an item its arg does not accept, a second run of the same arg, and a starter without the prompt's permission", async ({
    expect,
  }) => {
    const p = await project();
    const done = await createTestQuest(w.alepha, p, {
      acceptedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    });
    await expect(
      run("work-quest", { args: { quest: String(done.shortId) } }),
    ).rejects.toThrow("accepts a quest todo or in_progress");

    const open = await createTestQuest(w.alepha, p);
    const first = await run("work-quest", {
      args: { quest: String(open.shortId) },
    });
    await expect(
      run("work-quest", { args: { quest: String(open.shortId) } }),
    ).rejects.toThrow(`: job ${first.jobId}`);
    const other = await createTestQuest(w.alepha, p);
    await run("work-quest", { args: { quest: String(other.shortId) } });

    const user = await w.entities.users.create({});
    await createTestMember(w.alepha, p, user.id, { rank: "member" });
    const member: UserAccountToken = { id: user.id, roles: ["user"] };
    // A custom prompt runs under machine:update, which a Member lacks.
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: { name: "nightly", text: "List the open quests." },
      },
      { user: w.owner },
    );
    await expect(run("nightly", {}, member)).rejects.toThrow(
      "A run of nightly needs the machine:update permission",
    );
  });

  it("runs with the prompt's own source, never a run's", async ({ expect }) => {
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
    const read = await job((await run("security-check")).jobId);
    expect(read.input.source).toEqual({ mode: "read" });
    expect(read.input.lane).toBe("read");
    await w.repos.jobs.updateById(read.id, { status: "succeeded" });

    await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "security-check" },
        body: { source: "none" },
      },
      { user: w.owner },
    );
    const none = await job((await run("security-check")).jobId);
    expect(none.input.source).toEqual({ mode: "none" });
  });

  it("runs a custom prompt under machine:update, its args rendered, for 4 hours", async ({
    expect,
  }) => {
    const epic = await createTestEpic(w.alepha, await project(), {
      title: "Cart",
      status: "ready",
    });
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "crash",
          text: "Investigate {{epic.reference}} {{epic.title}} in {{project}}.",
          args: [{ name: "epic", type: "epic" }],
          source: "none",
        },
      },
      { user: w.owner },
    );
    const row = await job(
      (await run("crash", { args: { epic: String(epic.number) } })).jobId,
    );
    expect(row.input.prompt).toContain(`Investigate #E${epic.number} Cart in `);
    expect(row.input.timeoutSeconds).toBe(14_400);
    expect(row.prompt).toBe("crash");
    // The text as written, before its args and the preamble (#Q4435).
    const written =
      "Investigate {{epic.reference}} {{epic.title}} in {{project}}.";
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(written),
    );
    expect(row.promptHash).toBe(
      Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
    );
  });

  it("runs for the time the project set on a prompt, custom or built-in, and back to the default once cleared", async ({
    expect,
  }) => {
    const update = (name: string, body: Record<string, unknown>) =>
      prompts.updatePrompt.run(
        { params: { projectId: w.projectId, name }, body: body as never },
        { user: w.owner },
      );
    const created = await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: { name: "npm-update", text: "Bump.", timeoutSeconds: 5400 },
      },
      { user: w.owner },
    );
    expect(created.timeoutSeconds).toBe(5400);
    const first = await job((await run("npm-update")).jobId);
    expect(first.input.timeoutSeconds).toBe(5400);
    await w.repos.jobs.updateById(first.id, { status: "succeeded" });

    // A built-in runs for 4 h, whatever it triages; a time the project set
    // wins over it.
    const plain = await job((await run("triage")).jobId);
    expect(plain.input.timeoutSeconds).toBe(14_400);
    await w.repos.jobs.updateById(plain.id, { status: "succeeded" });
    expect(
      (await update("triage", { timeoutSeconds: 7200 })).timeoutSeconds,
    ).toBe(7200);
    const triage = await job((await run("triage")).jobId);
    expect(triage.input.timeoutSeconds).toBe(7200);

    expect(
      (await update("npm-update", { timeoutSeconds: null })).timeoutSeconds,
    ).toBe(14_400);
    expect((await run("npm-update")).jobId).toBeDefined();
    await expect(
      update("npm-update", { timeoutSeconds: 30 * 3600 }),
    ).rejects.toThrow();
  });

  it("gives a run the idle window the project set on its prompt, and Bay's default once cleared (#Q4718)", async ({
    expect,
  }) => {
    const update = (name: string, body: Record<string, unknown>) =>
      prompts.updatePrompt.run(
        { params: { projectId: w.projectId, name }, body: body as never },
        { user: w.owner },
      );
    const created = await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: { name: "long-build", text: "Build.", idleSeconds: 3600 },
      },
      { user: w.owner },
    );
    expect(created.idleSeconds).toBe(3600);
    const first = await job((await run("long-build")).jobId);
    expect(first.input.idleSeconds).toBe(3600);
    await w.repos.jobs.updateById(first.id, { status: "succeeded" });

    // A built-in names none until the project sets one.
    const plain = await job((await run("triage")).jobId);
    expect(plain.input.idleSeconds).toBeUndefined();
    await w.repos.jobs.updateById(plain.id, { status: "succeeded" });
    expect((await update("triage", { idleSeconds: 1800 })).idleSeconds).toBe(
      1800,
    );
    const triage = await job((await run("triage")).jobId);
    expect(triage.input.idleSeconds).toBe(1800);
    await w.repos.jobs.updateById(triage.id, { status: "succeeded" });

    expect(
      (await update("long-build", { idleSeconds: null })).idleSeconds,
    ).toBeUndefined();
    const cleared = await job((await run("long-build")).jobId);
    expect(cleared.input.idleSeconds).toBeUndefined();
    await expect(update("long-build", { idleSeconds: 30 })).rejects.toThrow();
  });

  it("runs the account a run names, else the prompt's, else the project's default, with its agent (#Q4636)", async ({
    expect,
  }) => {
    // Agent accounts are sealed with the app's secret.
    await w.stop();
    w = await automationWorld({
      APP_SECRET: "a-strong-unique-secret-for-the-prompt-runs-spec",
    });
    prompts = w.alepha.inject(PromptController);
    const accounts = w.alepha.inject(AccountController);
    const add = (name: string) =>
      accounts.createAccount(
        {
          params: { projectId: w.projectId },
          body: {
            name,
            provider: "claude",
            config: { kind: "subscription" },
            secret: `sk-ant-oat01-${name.replace(" ", "")}-0123456789abcdef`,
          },
        },
        { user: w.owner },
      );
    const max = await add("Team Max");
    const pro = await add("Team Pro");

    // None named anywhere: the project's default, the oldest here.
    const plain = await job((await run("weekly-status")).jobId);
    expect(plain.input).toMatchObject({
      agent: "claude",
      agentAccount: { id: max.id, name: "Team Max" },
      workspace: "status",
    });
    await w.repos.jobs.updateById(plain.id, { status: "succeeded" });

    // The prompt's own account.
    await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "security-check" },
        body: { agentAccount: "Team Pro" } as never,
      },
      { user: w.owner },
    );
    const stored = await job((await run("security-check")).jobId);
    expect(stored.input.agentAccount).toEqual({
      id: pro.id,
      name: "Team Pro",
    });
    await w.repos.jobs.updateById(stored.id, { status: "succeeded" });

    // A run naming one wins over the prompt's.
    const named = await job(
      (await run("security-check", { agentAccount: "Team Max" })).jobId,
    );
    expect(named.input.agentAccount).toEqual({
      id: max.id,
      name: "Team Max",
    });
  });

  it("gives each built-in its key pin, workspace and time", async ({
    expect,
  }) => {
    const p = await project();
    const draft = await createTestEpic(w.alepha, p, { status: "draft" });
    const ready = await createTestEpic(w.alepha, p, { status: "ready" });
    const item = await w.file();
    const review = await job(
      (await run("review-epic", { args: { epic: String(draft.number) } }))
        .jobId,
    );
    expect(review.input).toMatchObject({
      workspace: "review",
      key: { epicId: draft.number },
    });
    expect(review.input.prompt).toContain("This run's rules");
    const work = await job(
      (await run("work-epic", { args: { epic: String(ready.number) } })).jobId,
    );
    expect(work.input).toMatchObject({
      key: { epicId: ready.number },
      timeoutSeconds: 43_200,
    });
    // Each epic keeps the job that ran on it, the two apart (#Q5888).
    const epicRow = (id: number) =>
      w.entities.epics.getOne({ where: { id: { eq: id } } });
    expect(await epicRow(ready.id)).toMatchObject({ agentWorkJobId: work.id });
    expect((await epicRow(ready.id)).agentReviewJobId).toBeUndefined();
    expect((await epicRow(draft.id)).agentReviewJobId).toBe(review.id);
    expect((await epicRow(draft.id)).agentWorkJobId).toBeUndefined();
    const feedback = await job(
      (await run("work-feedback", { args: { feedback: String(item.shortId) } }))
        .jobId,
    );
    expect(feedback.input.key).toMatchObject({ feedbackId: item.shortId });
    const triage = await run("triage");
    const triaged = await job(triage.jobId);
    expect(triaged.input).toMatchObject({
      workspace: "triage",
      key: { feedbackIds: [item.shortId] },
    });
    expect(triaged.input.prompt).toContain("Triage the whole feedback inbox");
    // A run with no source needs no repository: the loose run's does.
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
    const loose = await job((await run("work-loose-quests")).jobId);
    expect(loose.input.timeoutSeconds).toBe(43_200);
  });

  it("keeps the agent's final reply on the job, from the terminal ack", async ({
    expect,
  }) => {
    const out = await run("weekly-status");
    const row = await job(out.jobId);
    await ackMachineCommand(w.alepha, row.machineId!, {
      id: row.commandId!,
      status: "running",
    });
    await endTestJob(w.alepha, row.machineId!, row.commandId!, {
      status: "done",
      exitCode: 0,
      result: "## The week\n\nShipped two quests.",
      resultTruncated: true,
    });
    const ended = await job(out.jobId);
    expect(ended).toMatchObject({
      status: "succeeded",
      result: "## The week\n\nShipped two quests.",
      resultTruncated: true,
    });
  });

  it("supports explicit host-login runs, enforces mutual exclusivity, pair precedence, live host models, zero-account fallback, and queued/triggered propagation (#Q4879)", async ({
    expect,
  }) => {
    await w.stop();
    w = await automationWorld({
      APP_SECRET: "a-strong-unique-secret-for-host-login-prompt-runs",
    });
    prompts = w.alepha.inject(PromptController);
    const accounts = w.alepha.inject(AccountController);
    // The machine has both antigravity (signed in, live models) and claude
    // (signed in).
    await setTestRunners(w.alepha, w.machineId, {
      user: "bay-agent",
      tools: [
        {
          name: "antigravity",
          kind: "agent",
          found: true,
          version: "1.5.27",
          signedIn: true,
          models: [
            { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
            { id: "gemini-4-custom-live", label: "Gemini 4 Custom" },
          ],
        },
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2.1.332",
          signedIn: true,
          account: "dev@example.com",
        },
      ],
    });

    // Zero-account project genuinely having no accounts falls back to the
    // host's first signed-in host agent, including via AgentJobs.start
    // (used by the Lander and other core callers).
    const zeroAcctRun = await job((await run("weekly-status")).jobId);
    expect(zeroAcctRun.input.agent).toBe("antigravity");
    expect(zeroAcctRun.input.hostLogin).toBe(true);
    expect(zeroAcctRun.input.agentAccount).toBeUndefined();
    await w.repos.jobs.updateById(zeroAcctRun.id, { status: "succeeded" });

    const startedDirect = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      startedBy: w.owner.id,
      subjectType: "pull_request",
      subjectId: "1",
      prompt: "Land PR #1.",
      source: { mode: "none" },
      record: {
        prompt: "land-pr",
        args: [],
        cause: { kind: "hand" },
      },
    });
    const directJob = await job(startedDirect.id);
    expect(directJob.input.agent).toBe("antigravity");
    expect(directJob.input.hostLogin).toBe(true);
    expect(directJob.input.agentAccount).toBeUndefined();
    await w.repos.jobs.updateById(directJob.id, { status: "succeeded" });

    const createdAccount = await accounts.createAccount.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "team-claude",
          provider: "claude",
          config: { kind: "subscription" },
          secret: "sk-ant-oat01-0123456789abcdef0123456789abcdef",
        },
      },
      { user: w.owner },
    );
    await accounts.setDefaultAccount.run(
      {
        params: { projectId: w.projectId, account: createdAccount.name },
        body: { capability: "agent" },
      },
      { user: w.owner },
    );
    // Add a second machine without antigravity to test effective assertWhere on
    // host change.
    const linuxHost = await createTestMachine(w.alepha, {
      projectId: w.projectId,
      slug: "linux-only",
      createdBy: w.owner.id,
      runners: {
        user: "bay",
        tools: [
          {
            name: "claude",
            kind: "agent",
            found: true,
            version: "2.1.7",
            signedIn: false,
          },
        ],
      },
    });

    // Passing both agent and agentAccount is refused on update and run.
    await expect(
      prompts.updatePrompt.run(
        {
          params: { projectId: w.projectId, name: "weekly-status" },
          body: { agent: "antigravity", agentAccount: "team-claude" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow("not both");
    await expect(
      run("weekly-status", {
        agent: "antigravity",
        agentAccount: "team-claude",
      }),
    ).rejects.toThrow("not both");

    // Save agentAccount on prompt, then override with explicit body.agent (pair precedence).
    await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "weekly-status" },
        body: { agentAccount: "team-claude" },
      },
      { user: w.owner },
    );
    const agyRun = await job(
      (
        await run("weekly-status", {
          agent: "antigravity",
          model: "gemini-4-custom-live",
        })
      ).jobId,
    );
    expect(agyRun.input.agent).toBe("antigravity");
    expect(agyRun.input.hostLogin).toBe(true);
    expect(agyRun.input.agentAccount).toBeUndefined();
    expect(agyRun.input.model).toBe("gemini-4-custom-live");
    await w.repos.jobs.updateById(agyRun.id, { status: "succeeded" });

    // Updating prompt to agent clears agentAccount; moving host to linux-only is caught.
    const savedAgy = await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "weekly-status" },
        body: { agent: "antigravity" },
      },
      { user: w.owner },
    );
    expect(savedAgy.agent).toBe("antigravity");
    expect(savedAgy.agentAccount).toBeUndefined();
    await expect(
      prompts.updatePrompt.run(
        {
          params: { projectId: w.projectId, name: "weekly-status" },
          body: { host: linuxHost.slug },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow("reports no antigravity agent");

    // body.agentAccount overrides prompt.agent (pair precedence).
    const acctRun = await job(
      (await run("weekly-status", { agentAccount: "team-claude" })).jobId,
    );
    expect(acctRun.input.agent).toBe("claude");
    expect(acctRun.input.agentAccount?.name).toBe("team-claude");
    expect(acctRun.input.hostLogin).toBeUndefined();
    await w.repos.jobs.updateById(acctRun.id, { status: "succeeded" });

    // Explicit Claude (host) works on a dual agent too.
    const claudeHostRun = await job(
      (await run("weekly-status", { agent: "claude" })).jobId,
    );
    expect(claudeHostRun.input.agent).toBe("claude");
    expect(claudeHostRun.input.hostLogin).toBe(true);
    expect(claudeHostRun.input.agentAccount).toBeUndefined();
    await w.repos.jobs.updateById(claudeHostRun.id, { status: "succeeded" });

    // Queued custom prompt propagates agent through prompt_queue and startQueued.
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "queued-check",
          text: "Check status.",
          concurrency: "queue",
        },
      },
      { user: w.owner },
    );
    const first = await run("queued-check", { agent: "claude" });
    const second = await run("queued-check", { agent: "antigravity" });
    expect(second.queuedBehind).toBe(first.jobId);
    await w.repos.jobs.updateById(first.jobId!, { status: "succeeded" });
    await w.alepha
      .inject(PromptTriggers)
      .startQueued(w.projectId, "queued-check", "[]");
    const allQueuedJobs = await w.repos.jobs.findMany({
      where: { prompt: { eq: "queued-check" } },
    });
    expect(allQueuedJobs.some((j) => j.input.agent === "antigravity")).toBe(
      true,
    );
    for (const j of allQueuedJobs) {
      await w.repos.jobs.updateById(j.id, { status: "succeeded" });
    }

    // Scheduled trigger propagates saved prompt.agent (hostLogin) through PromptTriggers.tick.
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "scheduled-agy",
          text: "Run scheduled check.",
          agent: "antigravity",
        },
      },
      { user: w.owner },
    );
    await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "scheduled-agy" },
        body: { on: "daily@7" },
      },
      { user: w.owner },
    );
    const scheduledRow = await prompts.getPrompt.run(
      { params: { projectId: w.projectId, name: "scheduled-agy" } },
      { user: w.owner },
    );
    expect(
      await w.alepha.inject(PromptTriggers).tick(scheduledRow.nextRunAt!),
    ).toBe(1);
    const [triggeredJob] = await w.repos.jobs.findMany({
      where: { prompt: { eq: "scheduled-agy" } },
    });
    expect(triggeredJob?.input.agent).toBe("antigravity");
    expect(triggeredJob?.input.hostLogin).toBe(true);
    expect(triggeredJob?.input.agentAccount).toBeUndefined();
    if (triggeredJob) {
      await w.repos.jobs.updateById(triggeredJob.id, { status: "succeeded" });
    }

    // Antigravity works on a lent machine (Decision 6: host-signed-in agents
    // travel with the machine).
    const lentHost = await createTestMachine(w.alepha, {
      slug: "lent-mac",
      createdBy: w.owner.id,
      runners: {
        user: "bay-agent",
        tools: [
          {
            name: "antigravity",
            kind: "agent",
            found: true,
            version: "1.5.27",
            signedIn: true,
          },
        ],
      },
    });
    await w.alepha.inject(ProjectMachineController).lendMachine.run(
      {
        params: { projectId: lentHost.projectId, machine: lentHost.id },
        body: { projectId: w.projectId },
      },
      { user: w.owner },
    );
    const lentRun = await job(
      (
        await run("weekly-status", {
          host: "lent-mac",
          agent: "antigravity",
        })
      ).jobId,
    );
    expect(lentRun.machineId).toBe(lentHost.id);
    expect(lentRun.input.agent).toBe("antigravity");
    expect(lentRun.input.hostLogin).toBe(true);
    expect(lentRun.input.agentAccount).toBeUndefined();
    await w.repos.jobs.updateById(lentRun.id, { status: "succeeded" });

    // Revoking the project's account refuses named runs AND never silently
    // falls back to `<Agent> (host)` on unnamed runs (Decision 12).
    await accounts.revokeAccount.run(
      { params: { projectId: w.projectId, account: createdAccount.name } },
      { user: w.owner },
    );
    await expect(
      run("weekly-status", { agentAccount: createdAccount.name }),
    ).rejects.toThrow("revoked");

    await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "weekly-status" },
        body: { agent: null },
      },
      { user: w.owner },
    );
    const revokedDefaultJob = await job((await run("weekly-status")).jobId);
    expect(revokedDefaultJob.input.hostLogin).toBeUndefined();
    expect(revokedDefaultJob.input.agentAccount).toBeUndefined();
    expect(revokedDefaultJob.status).toBe("failed");
    expect(revokedDefaultJob.reason).toContain("No agent account selected");

    // Deleting the default account also leaves defaultAgentAccountId set, so
    // an unnamed run still fails on dispatch instead of silently falling back.
    await accounts.deleteAccount.run(
      { params: { projectId: w.projectId, account: createdAccount.name } },
      { user: w.owner },
    );
    const deletedDefaultJob = await job((await run("weekly-status")).jobId);
    expect(deletedDefaultJob.input.hostLogin).toBeUndefined();
    expect(deletedDefaultJob.input.agentAccount).toBeUndefined();
    expect(deletedDefaultJob.status).toBe("failed");
    expect(deletedDefaultJob.reason).toContain("No agent account selected");
  });

  it("refuses work-epic while its dependsOn predecessor is not completed (including landing), while allowing review-epic (#Q5411)", async ({
    expect,
  }) => {
    const p = await project();
    const predecessor = await createTestEpic(w.alepha, p, {
      status: "in_progress",
    });
    const blocked = await createTestEpic(w.alepha, p, { status: "ready" });
    await w.entities.epics.updateById(blocked.id, {
      dependsOn: predecessor.id,
    });

    await expect(
      run("work-epic", { args: { epic: String(blocked.number) } }),
    ).rejects.toThrow(
      `Cannot work on Epic #E${blocked.number}: it depends on Epic #E${predecessor.number}, which is not completed.`,
    );

    // Landing predecessor still blocks work-epic: its PR has not merged yet.
    await w.entities.epics.updateById(predecessor.id, { status: "landing" });
    await expect(
      run("work-epic", { args: { epic: String(blocked.number) } }),
    ).rejects.toThrow(
      `Cannot work on Epic #E${blocked.number}: it depends on Epic #E${predecessor.number}, which is landing and its pull request has not merged yet.`,
    );

    // review-epic stays allowed on a dependency-blocked epic.
    const review = await run("review-epic", {
      args: { epic: String(blocked.number) },
    });
    expect(review.jobId).toBeTruthy();

    // Once the predecessor is completed, work-epic runs.
    await w.entities.epics.updateById(predecessor.id, { status: "completed" });
    const work = await run("work-epic", {
      args: { epic: String(blocked.number) },
    });
    expect(work.jobId).toBeTruthy();
  });
});
