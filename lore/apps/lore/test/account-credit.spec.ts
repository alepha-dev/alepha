import {
  AccountController,
  AccountCreditService,
  AgentAccountService,
  type HostJobSummary,
} from "@lore/core/api";
import { accounts } from "@lore/core/schemas";
import { endTestJob } from "@lore/core/testing/machines";
import { ContextLimitContinuation, PromptRunService } from "@lore/prompts/api";
import { AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { RepositoryProvider } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

const TOKEN = "sk-ant-oat01-CREDIT-SPEC-0123456789abcdef";

/**
 * An agent account out of credit (#Q5162): the first job its provider stops
 * for want of credit marks it exhausted; a run by hand on it is refused, a
 * triggered one moves to another account or waits, and the account works
 * again when a job of it succeeds, which starts what waited.
 */
describe("agent account out of credit", () => {
  let w: AutomationWorld;
  let runs: PromptRunService;
  let exhausted: Array<{ accountName: string; jobId: string }>;
  let recovered: string[];

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "a-strong-unique-secret-for-the-account-credit-spec",
    });
    runs = w.alepha.inject(PromptRunService);
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        name: "team-max",
        agent: "claude",
        kind: "subscription",
        secret: TOKEN,
      },
      w.owner,
    );
    exhausted = [];
    recovered = [];
    w.alepha.events.on("account:exhausted", ({ accountName, job }) => {
      exhausted.push({ accountName, jobId: job.id });
    });
    w.alepha.events.on("account:recovered", ({ accountName }) => {
      recovered.push(accountName);
    });
  });

  afterEach(async () => {
    await w.stop();
  });

  const job = (id: string | undefined) =>
    w.repos.jobs.getOne({ where: { id: { eq: id as string } } });

  const end = async (
    id: string | undefined,
    outcome: { status: "done" } | { status: "failed"; reason: string },
  ) => {
    const row = await job(id);
    if (!row.commandId || !row.machineId) {
      throw new AlephaError(`Job ${id} was never dispatched`);
    }
    await endTestJob(w.alepha, row.machineId, row.commandId, outcome);
    return job(id);
  };

  const byHand = () => runs.run(w.projectId, w.owner, "security-check", {});
  const scheduled = () =>
    runs.run(w.projectId, w.owner, "security-check", {}, { kind: "schedule" });

  const account = (name: string) =>
    w.alepha
      .inject(RepositoryProvider)
      .getRepository(accounts)
      .getOne({ where: { name: { eq: name } } });

  it("records the job as out of credit and marks the account exhausted, once", async ({
    expect,
  }) => {
    const first = await byHand();
    const ended = await end(first.jobId, {
      status: "failed",
      reason: "the agent exited with status 1: Credit balance is too low",
    });
    expect(ended.status).toBe("failed");
    expect(ended.reason).toBe(
      "out_of_credit: the agent exited with status 1: Credit balance is too low",
    );
    expect(AccountCreditService.isOutOfCreditReason(ended.reason)).toBe(true);
    expect(exhausted).toEqual([{ accountName: "team-max", jobId: ended.id }]);

    const marked = (await account("team-max")).exhaustion;
    expect(marked).toMatchObject({ jobId: ended.id, strikes: 1 });
    expect(Date.parse(marked!.retryAt) - Date.parse(marked!.at)).toBe(
      30 * 60_000,
    );
    // The Accounts page reads it.
    const { items } = await w.alepha
      .inject(AccountController)
      .listAccounts(
        { params: { projectId: w.projectId }, query: {} },
        { user: w.owner },
      );
    expect(items.find((it) => it.name === "team-max")?.exhaustion).toEqual(
      marked,
    );
  });

  it("refuses a run by hand up front, with the reason", async ({ expect }) => {
    await end((await byHand()).jobId, {
      status: "failed",
      reason: "Credit balance is too low",
    });
    const before = await w.repos.jobs.findMany({});
    await expect(byHand()).rejects.toThrow(
      'The agent account "team-max" is out of credit since',
    );
    expect(await w.repos.jobs.findMany({})).toHaveLength(before.length);
  });

  it("holds a triggered run while no other account can take it, and starts it when the account works again", async ({
    expect,
  }) => {
    await end((await byHand()).jobId, {
      status: "failed",
      reason: "Credit balance is too low",
    });
    // A scheduled prompt, as its trigger runs it.
    await w.controller.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "security-check" },
        body: { on: "hourly", enabled: true },
      },
      { user: w.owner },
    );
    const held = await scheduled();
    expect(held.jobId).toBeUndefined();
    expect(held.heldFor).toContain('"team-max" is out of credit');
    expect(await w.waiting()).toHaveLength(1);
    // A member's run of the same args is refused, and leaves it waiting.
    await expect(byHand()).rejects.toThrow("is out of credit since");
    expect(await w.waiting()).toHaveLength(1);

    // The retry comes: one job may try the account, and it works.
    const dateTime = w.alepha.inject(DateTimeProvider);
    await dateTime.travel([31, "minutes"]);
    // Another prompt's run: one of the same args would take the waiting
    // run's place, as any run by hand does.
    const probe = await runs.run(w.projectId, w.owner, "work-loose-quests", {});
    expect(probe.jobId).toBeDefined();
    await end(probe.jobId, { status: "done" });
    expect(recovered).toEqual(["team-max"]);
    expect((await account("team-max")).exhaustion).toBeUndefined();

    await w.drain();
    expect(await w.waiting()).toHaveLength(0);
    const started = await w.repos.jobs.findMany({
      where: { status: { inArray: ["queued", "running"] } },
    });
    expect(started).toHaveLength(1);
    expect(started[0]!.cause).toMatchObject({ kind: "schedule" });
  });

  it("moves a triggered run to another account of the same agent", async ({
    expect,
  }) => {
    await end((await byHand()).jobId, {
      status: "failed",
      reason: "Credit balance is too low",
    });
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        name: "backup",
        agent: "claude",
        kind: "subscription",
        secret: `${TOKEN}-2`,
      },
      w.owner,
    );
    const moved = await job((await scheduled()).jobId);
    expect(moved.input.agentAccount?.name).toBe("backup");
    expect(await w.waiting()).toHaveLength(0);
  });

  it("pushes the retry further when the probe stops again, without a second exhaustion", async ({
    expect,
  }) => {
    await end((await byHand()).jobId, {
      status: "failed",
      reason: "Credit balance is too low",
    });
    await w.alepha.inject(DateTimeProvider).travel([31, "minutes"]);
    // Two probes start in the open window and both stop: one strike.
    const one = await byHand();
    const two = await runs.run(w.projectId, w.owner, "work-loose-quests", {});
    const probe = await end(one.jobId, {
      status: "failed",
      reason: "Credit balance is too low",
    });
    await end(two.jobId, {
      status: "failed",
      reason: "Credit balance is too low",
    });
    const marked = (await account("team-max")).exhaustion;
    expect(marked).toMatchObject({ jobId: probe.id, strikes: 2 });
    expect(
      Date.parse(marked!.retryAt) -
        w.alepha.inject(DateTimeProvider).nowMillis(),
    ).toBe(60 * 60_000);
    expect(exhausted).toHaveLength(1);
    await expect(byHand()).rejects.toThrow("is out of credit since");
  });

  it("tells the account's owner once per exhaustion, in the inbox, naming the job and what waits on it (#Q5163)", async ({
    expect,
  }) => {
    const first = await job(
      (await runs.run(w.projectId, w.owner, "work-loose-quests", {})).jobId,
    );
    await end(first.id, {
      status: "failed",
      reason:
        "out_of_credit: (left unfinished: pull request #560 still a draft) Credit balance is too low",
    });
    // The probe stops again: no second message.
    await w.alepha.inject(DateTimeProvider).travel([31, "minutes"]);
    await end((await byHand()).jobId, {
      status: "failed",
      reason: "Credit balance is too low",
    });
    await w.drain(["project-events.deliver", "system.notifications.send"]);

    const inbox = await w.repos.inbox.findMany({
      where: { userId: { eq: w.owner.id } },
    });
    const told = inbox.filter((it) => it.title?.includes("ran out of credit"));
    expect(told).toHaveLength(1);
    expect(told[0]!.title).toBe("The agent account team-max ran out of credit");
    expect(told[0]!.body ?? "").toContain(
      `job ${first.id.slice(0, 8)} (work-loose-quests)`,
    );
    expect(told[0]!.body ?? "").toContain(
      "Waiting on it: pull request #560 still a draft.",
    );
    expect(told[0]!.href ?? "").toMatch(/\/settings\/accounts$/);
    // Its row, in-app and email, written for them.
    const rows = await w.repos.subscriptions.findMany({
      where: { event: { eq: "account.exhausted" } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      memberId: w.owner.id,
      channels: ["inapp", "email"],
    });

    // Works again, runs out again: told again.
    await w.alepha
      .inject(AccountCreditService)
      .recover(first.input.agentAccount!.id, "job");
    await w.alepha.inject(DateTimeProvider).travel([1, "minutes"]);
    await end((await byHand()).jobId, {
      status: "failed",
      reason: "Credit balance is too low",
    });
    await w.drain(["project-events.deliver", "system.notifications.send"]);
    expect(
      (
        await w.repos.inbox.findMany({
          where: { userId: { eq: w.owner.id } },
        })
      ).filter((it) => it.title?.includes("ran out of credit")),
    ).toHaveLength(2);
  });

  describe("a job it stranded (#Q5161)", () => {
    const LEFT =
      "out_of_credit: (left unfinished: quest #Q1 still in progress and pull request #560 still a draft) Credit balance is too low";

    /**
     * A work-loose-quests run on the account, stopped out of credit with
     * work left, as `HostJobService.end` records it.
     */
    const strand = async () => {
      const first = await job(
        (await runs.run(w.projectId, w.owner, "work-loose-quests", {})).jobId,
      );
      await w.repos.logs.create({
        jobId: first.id,
        stream: "stdout",
        offset: 0,
        data: `${JSON.stringify({ type: "system", subtype: "init", session_id: first.input.session?.id, cwd: "/w" })}\n`,
      });
      return end(first.id, { status: "failed", reason: LEFT });
    };

    const resumes = (parentJobId: string) =>
      w.repos.jobs
        .findMany({ where: { kind: { eq: "agent" } } })
        .then((rows) =>
          rows.filter(
            (it) =>
              it.cause?.kind === "continuation" &&
              it.cause.parentJobId === parentJobId,
          ),
        );

    it("keeps what it left in its reason, and waits while the account is empty", async ({
      expect,
    }) => {
      expect(
        AccountCreditService.reasonOf(
          { reason: "Credit balance is too low" },
          "unfinished: the agent exited 0 with quest #Q1 still in progress",
        ),
      ).toBe(
        "out_of_credit: (left unfinished: quest #Q1 still in progress) Credit balance is too low",
      );
      const first = await strand();
      expect(first.reason).toBe(LEFT);
      expect(AccountCreditService.isStranded(first.reason)).toBe(true);
      // Its end continues nothing: the account is out of credit.
      expect(ContextLimitContinuation.continuableOf(first)).toBeUndefined();
      expect(await resumes(first.id)).toHaveLength(0);
    });

    it("resumes it on the same branch and session once the account works again, once", async ({
      expect,
    }) => {
      const first = await strand();
      const account = await w.repos.jobs
        .getOne({ where: { id: { eq: first.id } } })
        .then((it) => it.input.agentAccount!);
      await w.alepha.inject(AccountCreditService).recover(account.id, "job");

      const [next] = await resumes(first.id);
      expect(next).toBeDefined();
      expect(next!.cause).toEqual({
        kind: "continuation",
        parentJobId: first.id,
        attempt: 1,
        reason: "out_of_credit",
        origin: "hand",
      });
      expect(next!.input.agentAccount?.id).toBe(account.id);
      expect(next!.input.source).toEqual({
        ...first.input.source,
        resume: true,
      });
      expect(next!.input.session?.resume).toBe(true);
      expect(next!.input.prompt).toContain("ran out of credit");

      // A second recovery does not resume the same job twice.
      await w.alepha.inject(AccountCreditService).exhaust({
        ...first,
        queuedAt: w.alepha.inject(DateTimeProvider).nowISOString(),
      } as unknown as HostJobSummary);
      await w.alepha.inject(AccountCreditService).recover(account.id, "job");
      expect(await resumes(first.id)).toHaveLength(1);
    });

    it("lets a resume stopped out of credit again wait for the next recovery", async ({
      expect,
    }) => {
      const first = await strand();
      const credit = w.alepha.inject(AccountCreditService);
      const accountId = first.input.agentAccount!.id;
      await credit.recover(accountId, "job");
      const [next] = await resumes(first.id);
      await w.repos.logs.create({
        jobId: next!.id,
        stream: "stdout",
        offset: 0,
        data: `${JSON.stringify({ type: "system", subtype: "init", session_id: next!.input.session?.id, cwd: "/w" })}\n`,
      });
      const stopped = await end(next!.id, { status: "failed", reason: LEFT });
      // Nothing starts on its own end: it waits.
      expect(await resumes(stopped.id)).toHaveLength(0);
      expect((await account("team-max")).exhaustion).toBeDefined();

      await credit.recover(accountId, "job");
      const [again] = await resumes(stopped.id);
      expect(again!.cause).toMatchObject({
        kind: "continuation",
        attempt: 2,
        reason: "out_of_credit",
      });
    });
  });

  it("classifies what the agents say, and leaves a rate limit or another failure alone", ({
    expect,
  }) => {
    for (const reason of [
      "Credit balance is too low",
      "the agent exited with status 1: Your credit balance is too low to access the Anthropic API",
      "quota_exceeded: insufficient_credits",
    ]) {
      expect(AccountCreditService.reasonOf({ reason }), reason).toMatch(
        /^out_of_credit: /,
      );
    }
    for (const reason of [
      "unfinished: the agent exited 0 with pull request #560 still a draft",
      "rate_limit_error: 429 Too Many Requests",
      "You have exceeded your monthly quota",
      "context_limit: Prompt is too long",
      'The agent account "team-max" is out of credit since 2026-12-15T00:00:00.000Z: top it up',
      "the agent exited with status 1",
    ]) {
      expect(AccountCreditService.reasonOf({ reason }), reason).toBeUndefined();
    }
    expect(
      AccountCreditService.reasonOf({
        reason: "the agent exited with status 1",
        result: "Credit balance is too low",
      }),
    ).toBe("out_of_credit: Credit balance is too low");
    // A reply that talks about credit is not one: only a short one, the
    // error alone, is read.
    expect(
      AccountCreditService.reasonOf({
        reason:
          "unfinished: the agent exited 0 with quest #Q1 still in progress",
        result:
          "Done. When the credit balance is too low, Lore now marks the account.",
      }),
    ).toBeUndefined();
    expect(
      AccountCreditService.reasonOf({
        reason: "the agent exited with status 1",
        result: `${"Shipped the credit work. ".repeat(20)}Credit balance is too low is now detected.`,
      }),
    ).toBeUndefined();
  });
});
