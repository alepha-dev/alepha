import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";
import { AccountQuotaService } from "../src/api/services/AccountQuotaService.ts";
import { AccountService } from "../src/api/services/AccountService.ts";
import { CopilotQuotaProbe } from "../src/api/services/CopilotQuotaProbe.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";

const GOOD = "github_pat_copilot_good_0123456789abcdef";
const REFUSED = "github_pat_copilot_refused_0123456789";

/**
 * A fake of GitHub's `GET /copilot_internal/user`: the premium allowance's
 * snapshot for {@link GOOD}, as measured on a real account, a 401 for any
 * other token. `remaining` and `overage` set what it answers next.
 */
const fakeGitHub = async () => {
  const state = { remaining: 24, overage: false, reset: "" };
  const seen: Array<{ auth?: string; path?: string }> = [];
  const server: Server = createServer((req, res) => {
    const auth = req.headers.authorization;
    seen.push({ auth, path: req.url });
    res.setHeader("content-type", "application/json");
    if (auth !== `Bearer ${GOOD}`) {
      res.statusCode = 401;
      res.end(JSON.stringify({ message: "Bad credentials" }));
      return;
    }
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        login: "someone",
        copilot_plan: "individual_pro",
        quota_reset_date_utc: state.reset,
        quota_snapshots: {
          chat: { unlimited: true, entitlement: 0, percent_remaining: 100 },
          premium_interactions: {
            entitlement: 1500,
            remaining: Math.round((1500 * state.remaining) / 100),
            percent_remaining: state.remaining,
            overage_permitted: state.overage,
            unlimited: false,
          },
        },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

const started: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const stop of started.splice(0).toReversed()) {
    await stop().catch(() => {});
  }
});

const setup = async (url: string) => {
  const alepha = Alepha.create({
    env: {
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-copilot-quota-spec",
      LORE_COPILOT_API_URL: url,
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreCoreApi);
  alepha.inject(CoreTestEntities);
  await alepha.start();
  started.push(() => alepha.stop());
  const row = await CoreTestEntities.of(alepha).users.create({});
  const me = { id: row.id, roles: ["user"] } as UserAccountToken;
  const home = await createTestProject(alepha, { createdBy: me.id });
  const service = alepha.inject(AccountService);
  let named = 0;
  const create = (secret: string) =>
    service.create(
      home.id,
      {
        name: `copilot-${++named}`,
        provider: "copilot",
        config: { kind: "github_token" },
        secret,
      },
      me,
    );
  const nextMonth = new Date(
    alepha.inject(DateTimeProvider).nowMillis() + 20 * 86_400_000,
  ).toISOString();
  return { alepha, me, home, service, create, nextMonth };
};

/**
 * A Copilot account's month is read by Lore itself from GitHub (#Q5297):
 * when the account is created, rotated or verified, and on the
 * quarter-hour sweep, with no job and no machine.
 */
describe("Copilot account quota", () => {
  it("reads the month when the account is created, with the account's own token", async ({
    expect,
  }) => {
    const github = await fakeGitHub();
    started.push(github.close);
    const w = await setup(github.url);
    github.state.reset = w.nextMonth;

    const account = await w.create(GOOD);
    expect(account.status).toBe("active");
    expect(account.quota).toEqual([
      expect.objectContaining({
        window: "monthly",
        status: "allowed",
        utilization: 0.76,
        resetsAt: w.nextMonth,
      }),
    ]);
    expect(github.seen).toEqual([
      { auth: `Bearer ${GOOD}`, path: "/copilot_internal/user" },
    ]);
  });

  it("keeps a token GitHub refuses active, with no bar", async ({ expect }) => {
    const github = await fakeGitHub();
    started.push(github.close);
    const w = await setup(github.url);

    const account = await w.create(REFUSED);
    expect(account.status).toBe("active");
    expect(account.quota).toBeUndefined();
  });

  it("follows the month on the sweep, and refuses the account once it is spent with no overage", async ({
    expect,
  }) => {
    const github = await fakeGitHub();
    started.push(github.close);
    const w = await setup(github.url);
    github.state.reset = w.nextMonth;
    const account = await w.create(GOOD);
    const quota = w.alepha.inject(AccountQuotaService);
    const ref = { id: account.id, name: account.name };

    github.state.remaining = 0;
    expect(await w.service.readQuotas()).toBe(1);
    const spent = await w.service.get(account.id);
    expect(spent.quota).toEqual([
      expect.objectContaining({
        window: "monthly",
        status: "rejected",
        utilization: 1,
      }),
    ]);
    expect(await quota.limitedRefusal(ref)).toContain("rate limited until");

    // A plan that pays past its allowance is never refused.
    github.state.overage = true;
    await w.service.verify(w.home.id, account.id);
    expect(await quota.limitedRefusal(ref)).toBeUndefined();

    // A revoked account is no longer asked.
    await w.service.revoke(w.home.id, account.id, w.me);
    const before = github.seen.length;
    expect(await w.service.readQuotas()).toBe(0);
    expect(github.seen.length).toBe(before);
  });

  it("reads no bar from an unlimited plan, one with no allowance, or another shape", ({
    expect,
  }) => {
    const seenAt = "2026-12-16T12:00:00.000Z";
    const of = (premium: unknown) =>
      CopilotQuotaProbe.windowOf(
        { quota_snapshots: { premium_interactions: premium } },
        seenAt,
      );
    expect(of({ unlimited: true, entitlement: 0 })).toBeUndefined();
    expect(of({ entitlement: 0, percent_remaining: 100 })).toBeUndefined();
    expect(of({ entitlement: 300 })).toBeUndefined();
    expect(CopilotQuotaProbe.windowOf("nope", seenAt)).toBeUndefined();
    expect(of({ entitlement: 300, percent_remaining: 5 })).toMatchObject({
      window: "monthly",
      status: "allowed_warning",
      utilization: 0.95,
    });
  });
});
