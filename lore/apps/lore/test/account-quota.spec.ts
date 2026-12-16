import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AccountController,
  AccountQuotaService,
  AccountService,
  AgentAccountService,
  MachineCommandTransport,
} from "@lore/core/api";
import { accounts, hostJobs } from "@lore/core/schemas";
import {
  ConnectedMachineTransport,
  createTestMachine,
} from "@lore/core/testing/machines";
import { AgentJobService } from "@lore/prompts/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";
import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

/**
 * A Claude subscription account's quota, read from its jobs' stream-json
 * (#Q5010, epic #E206): the recorded `rate_limit_event` lines below, an
 * `allowed` one with no utilization, an `allowed_warning` one with its
 * unified windows, and a `rejected` one.
 */
const ALLOWED = JSON.stringify({
  type: "rate_limit_event",
  rate_limit_info: { status: "allowed", rateLimitType: "five_hour" },
});

// Measured 2026-12-12 on a real job (resetsAt is epoch seconds).
const WARNING = JSON.stringify({
  type: "rate_limit_event",
  rate_limit_info: {
    status: "allowed_warning",
    resetsAt: 1797116400,
    rateLimitType: "seven_day",
    utilization: 0.94,
    surpassedThreshold: 0.75,
    unifiedWindows: {
      seven_day: {
        utilization: 0.94,
        resetsAt: 1797116400,
        status: "allowed_warning",
      },
    },
  },
});

const REJECTED = JSON.stringify({
  type: "rate_limit_event",
  rate_limit_info: {
    status: "rejected",
    resetsAt: 1797116400,
    rateLimitType: "seven_day",
    utilization: 1,
  },
});

const RESETS_AT = new Date(1797116400 * 1000).toISOString();

const TOKEN = "sk-ant-oat01-QUOTA-SPEC-0123456789abcdef";

class Repos {
  jobs = $repository(hostJobs);
  accounts = $repository(accounts);
}

const setup = async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lore-account-quota-"));
  const alepha = Alepha.create({
    env: {
      DATABASE_URL: ":memory:",
      DATA_DIR: dataDir,
      APP_SECRET: "a-strong-unique-secret-for-the-account-quota-spec",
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
  bootLore(alepha);
  const entities = alepha.inject(TestEntityRepositories);
  const repos = alepha.inject(Repos);
  await registerTestMachines(alepha);
  await alepha.start();
  const user = await entities.users.create({});
  const owner: UserAccountToken = { id: user.id, roles: ["user"] };
  const machine = await createTestMachine(alepha, {
    slug: "agent-1",
    createdBy: owner.id,
  });
  const account = await alepha.inject(AgentAccountService).create(
    machine.projectId,
    {
      name: "team-max",
      agent: "claude",
      kind: "subscription",
      secret: TOKEN,
    },
    owner,
  );
  return { alepha, dataDir, repos, owner, machine, account };
};

type World = Awaited<ReturnType<typeof setup>>;

describe("account quota from job logs", () => {
  let w: World;

  beforeEach(async () => {
    w = await setup();
  });

  afterEach(async () => {
    await w?.alepha.stop();
    await rm(w.dataDir, { recursive: true, force: true });
  });

  /**
   * A job of the account, its log fed as Bay's frames would be.
   */
  const jobOf = async () =>
    w.alepha.inject(AgentJobService).start({
      projectId: w.machine.projectId,
      prompt: "Triage feedback 4.",
      workspace: "triage",
      startedBy: w.owner.id,
      subjectType: "feedback",
      subjectId: "4",
      agentAccount: "team-max",
    });

  const log = async (jobId: string, ...lines: string[]) =>
    w.alepha.events.emit("host:job:log", {
      jobId,
      stream: "stdout",
      offset: 0,
      chunk: `${lines.join("\n")}\n`,
    });

  const listed = async () => {
    const { items } = await w.alepha
      .inject(AccountController)
      .listAccounts(
        { params: { projectId: w.machine.projectId }, query: {} },
        { user: w.owner },
      );
    return items.find((it) => it.name === "team-max");
  };

  it("keeps each window's last report, an allowed event leaving the known use in place", async ({
    expect,
  }) => {
    const job = await jobOf();
    // The recorded event, its reset moved a week ahead of the spec's clock.
    const resetsAt =
      Math.floor(w.alepha.inject(DateTimeProvider).nowMillis() / 1000) +
      7 * 86_400;
    const warning = WARNING.replaceAll("1797116400", String(resetsAt));
    await log(job.id, '{"type":"assistant"}', warning);
    await log(job.id, ALLOWED);

    const quota = (await listed())?.quota ?? [];
    expect(quota.find((it) => it.window === "seven_day")).toMatchObject({
      status: "allowed_warning",
      utilization: 0.94,
      resetsAt: new Date(resetsAt * 1000).toISOString(),
    });
    // No utilization on the wire, so none invented.
    expect(quota.find((it) => it.window === "five_hour")).toMatchObject({
      status: "allowed",
    });
    expect(
      quota.find((it) => it.window === "five_hour")?.utilization,
    ).toBeUndefined();

    // A later allowed report of the same window keeps the last known use.
    await log(
      job.id,
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed", rateLimitType: "seven_day" },
      }),
    );
    expect(
      (await listed())?.quota?.find((it) => it.window === "seven_day"),
    ).toMatchObject({ status: "allowed", utilization: 0.94 });
  });

  it("keeps a Copilot job's monthly window from Bay's quota line (#Q5257)", async ({
    expect,
  }) => {
    const job = await jobOf();
    const row = await w.repos.jobs.findById(job.id);
    await w.repos.jobs.updateById(job.id, {
      input: { ...row!.input, agent: "copilot" },
    });
    const quota = w.alepha.inject(AccountQuotaService);
    const now = Math.floor(
      w.alepha.inject(DateTimeProvider).nowMillis() / 1000,
    );
    // The first of next month can be 31 days ahead: believed.
    const resetsAt = now + 31 * 86_400;
    const line = (monthly: Record<string, unknown>) =>
      JSON.stringify({
        jsonrpc: "2.0",
        method: "_bay/quota",
        params: { agent: "copilot", windows: { monthly } },
      });

    await log(
      job.id,
      '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}',
      line({
        status: "allowed",
        utilization: 0.76,
        resetsAt,
        isUsingOverage: false,
      }),
    );
    expect(
      (await listed())?.quota?.find((it) => it.window === "monthly"),
    ).toMatchObject({
      status: "allowed",
      utilization: 0.76,
      resetsAt: new Date(resetsAt * 1000).toISOString(),
    });
    expect(
      await quota.limitedRefusal({ id: w.account.id, name: "team-max" }),
    ).toBeUndefined();

    // Spent, with no overage permitted: refused until the reset.
    await log(job.id, line({ status: "rejected", utilization: 1, resetsAt }));
    expect(
      await quota.limitedRefusal({ id: w.account.id, name: "team-max" }),
    ).toContain("rate limited until");
  });

  it("believes Bay's quota line only from a Claude or Copilot job", async ({
    expect,
  }) => {
    const job = await jobOf();
    const row = await w.repos.jobs.findById(job.id);
    await w.repos.jobs.updateById(job.id, {
      input: { ...row!.input, agent: "antigravity" },
    });
    await log(
      job.id,
      JSON.stringify({
        jsonrpc: "2.0",
        method: "_bay/quota",
        params: { windows: { monthly: { status: "allowed", utilization: 1 } } },
      }),
    );
    expect((await listed())?.quota).toBeUndefined();
  });

  it("ignores a job with no account and a chunk with no rate-limit event", async ({
    expect,
  }) => {
    const job = await jobOf();
    await log(job.id, '{"type":"assistant","message":{}}');
    expect((await listed())?.quota).toBeUndefined();
  });

  it("refuses the account while a rejected window has not reset", async ({
    expect,
  }) => {
    const job = await jobOf();
    const quota = w.alepha.inject(AccountQuotaService);
    const now = Math.floor(
      w.alepha.inject(DateTimeProvider).nowMillis() / 1000,
    );
    const rejected = (resetsAt: number) =>
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          resetsAt,
          rateLimitType: "five_hour",
          utilization: 1,
        },
      });

    await log(job.id, rejected(now + 3600));
    const until = new Date((now + 3600) * 1000).toISOString();
    expect(
      await quota.limitedRefusal({ id: w.account.id, name: "team-max" }),
    ).toBe(
      `The agent account "team-max" is rate limited until ${until}: pick another account, or run it after that`,
    );

    // Reported again with a reset already past: nothing refuses.
    await log(job.id, rejected(now - 60));
    expect(
      await quota.limitedRefusal({ id: w.account.id, name: "team-max" }),
    ).toBeUndefined();
  });

  it("refuses only for an account-wide window it believes, without overage, and forgets the quota on a new secret", async ({
    expect,
  }) => {
    const job = await jobOf();
    const quota = w.alepha.inject(AccountQuotaService);
    const now = Math.floor(
      w.alepha.inject(DateTimeProvider).nowMillis() / 1000,
    );
    const event = (info: Record<string, unknown>) =>
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", utilization: 1, ...info },
      });
    const refusal = () =>
      quota.limitedRefusal({ id: w.account.id, name: "team-max" });

    // A per-model window says nothing about a job on another model.
    await log(
      job.id,
      event({ rateLimitType: "seven_day_opus", resetsAt: now + 3600 }),
    );
    expect(await refusal()).toBeUndefined();
    // Paying past the window: nothing refuses.
    await log(
      job.id,
      event({
        rateLimitType: "five_hour",
        resetsAt: now + 3600,
        isUsingOverage: true,
      }),
    );
    expect(await refusal()).toBeUndefined();
    // A reset a year away is not believed.
    await log(
      job.id,
      event({ rateLimitType: "seven_day", resetsAt: now + 365 * 86_400 }),
    );
    expect(await refusal()).toBeUndefined();

    await log(
      job.id,
      event({ rateLimitType: "five_hour", resetsAt: now + 3600 }),
    );
    expect(await refusal()).toBeDefined();
    await w.alepha
      .inject(AccountService)
      .rotate(w.machine.projectId, "team-max", `${TOKEN}-new`, w.owner);
    expect(await refusal()).toBeUndefined();
    expect((await listed())?.quota).toBeUndefined();
  });
});

describe("AccountQuotaService.windowsOf", () => {
  it("reads every window of an event and skips a line cut across chunks", ({
    expect,
  }) => {
    const seenAt = "2026-12-12T10:00:00.000Z";
    expect(
      AccountQuotaService.windowsOf(
        `${WARNING}\n${REJECTED.slice(0, 30)}`,
        seenAt,
      ),
    ).toEqual([
      {
        window: "seven_day",
        status: "allowed_warning",
        utilization: 0.94,
        resetsAt: RESETS_AT,
        seenAt,
      },
    ]);
  });

  it("drops a use whose window has reset since", ({ expect }) => {
    const merged = AccountQuotaService.merge(
      [
        {
          window: "five_hour",
          status: "allowed_warning",
          utilization: 0.8,
          resetsAt: "2026-12-12T10:00:00.000Z",
          seenAt: "2026-12-12T09:00:00.000Z",
        },
      ],
      [
        {
          window: "five_hour",
          status: "allowed",
          seenAt: "2026-12-12T11:00:00.000Z",
        },
      ],
    );
    expect(merged).toEqual([
      {
        window: "five_hour",
        status: "allowed",
        seenAt: "2026-12-12T11:00:00.000Z",
      },
    ]);
  });
});
