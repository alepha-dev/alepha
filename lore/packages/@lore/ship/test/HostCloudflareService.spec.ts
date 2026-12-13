import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  LoreShipApi,
  CloudflareProbeService,
  HostCloudflareService,
} from "../src/api/index.ts";
import {
  DeployTestEntities,
  MemoryCloudflareProbeService,
} from "../src/testing/index.ts";

interface TestContext {
  alepha: Alepha;
  service: HostCloudflareService;
  probes: MemoryCloudflareProbeService;
}

const ACCOUNT = "0123456789abcdef0123456789abcdef";

const USER_TOKEN = `cfut_${"a1B2c3D4e5".repeat(4)}0123abcd`;

const ACCOUNT_TOKEN = `cfat_${"z9Y8x7W6v5".repeat(4)}beef0123`;

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      DATABASE_URL: ":memory:",
      APP_SECRET: "host-cloudflare-spec-secret",
    },
  });
  alepha.with({
    provide: CloudflareProbeService,
    use: MemoryCloudflareProbeService,
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);

  alepha.inject(DeployTestEntities);
  await alepha.start();

  return {
    alepha,
    service: alepha.inject(HostCloudflareService),
    probes: alepha.inject(MemoryCloudflareProbeService),
  };
};

describe("HostCloudflareService, the probe table", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  /**
   * ⚠️ This case is the contract with #1517 and with the guide at
   * `docs/6-ship/7-cloudflare-token.md`. When #1517 learns what a Lore
   * deploy really calls, this list, the table on `HostCloudflareService`
   * and that page change together. Nothing checks the drift.
   */
  it("asks nine endpoints: identity, then one per permission group", async ({
    expect,
  }) => {
    const passed = await ctx.service.check({
      accountId: ACCOUNT,
      token: USER_TOKEN,
    });

    expect(passed.outcome).toBe("passed");
    expect(ctx.probes.calls).toEqual([
      "/user/tokens/verify",
      `/accounts/${ACCOUNT}`,
      `/accounts/${ACCOUNT}/workers/scripts`,
      `/accounts/${ACCOUNT}/d1/database`,
      `/accounts/${ACCOUNT}/storage/kv/namespaces`,
      `/accounts/${ACCOUNT}/r2/buckets`,
      `/accounts/${ACCOUNT}/queues`,
      `/accounts/${ACCOUNT}/cfd_tunnel?per_page=1`,
      `/accounts/${ACCOUNT}/alerting/v3/policies`,
    ]);
    // No workers.dev subdomain probe: it proved the same group as `workers`
    // and answers error 10007 for an account that never registered one,
    // which a permission probe would read as a refusal.
    expect(ctx.probes.calls.some((it) => it.includes("subdomain"))).toBe(false);
    // No zone probe: a deploy's custom domain is an account-level call
    // under "Workers Scripts: Edit", and the front door's DNS: Edit is
    // checked per zone when it takes a domain over, not at save.
    expect(ctx.probes.calls.some((it) => it.includes("/zones"))).toBe(false);
  });

  it("verifies an account-owned token through the account endpoint", async ({
    expect,
  }) => {
    await ctx.service.check({ accountId: ACCOUNT, token: ACCOUNT_TOKEN });

    // A `cfat_` token is owned by the account and does not resolve through
    // `/user`, so the kind picks the endpoint.
    expect(ctx.probes.calls[0]).toBe(`/accounts/${ACCOUNT}/tokens/verify`);
  });

  it("names the permission group the failing probe proves", async ({
    expect,
  }) => {
    for (const [suffix, expected] of [
      ["/workers/scripts", "Workers Scripts: Edit"],
      ["/d1/database", "D1: Edit"],
      ["/storage/kv/namespaces", "Workers KV Storage: Edit"],
      ["/r2/buckets", "Workers R2 Storage: Edit"],
      ["/queues", "Queues: Edit"],
      ["/cfd_tunnel?per_page=1", "Cloudflare Tunnel: Edit"],
      ["/alerting/v3/policies", "Notifications: Edit"],
    ] as const) {
      ctx.probes.reset().refuse(suffix);

      const check = await ctx.service.check({
        accountId: ACCOUNT,
        token: USER_TOKEN,
      });

      // Cloudflare answers 10000 for every one of these, so the sentence
      // can only come from which probe was refused.
      expect(check).toMatchObject({ outcome: "failed", field: "token" });
      expect(check.outcome === "failed" && check.message).toContain(expected);
    }
  });

  it("names both readings of a failed account probe, against the account field", async ({
    expect,
  }) => {
    ctx.probes.refuse(`/accounts/${ACCOUNT}`);

    const check = await ctx.service.check({
      accountId: ACCOUNT,
      token: USER_TOKEN,
    });

    // "Valid token, wrong account id" is the more confusing failure and
    // looks identical on the wire to a missing permission, so the sentence
    // names both and the dialog puts it beside the account id.
    expect(check).toMatchObject({ outcome: "failed", field: "accountId" });
    expect(check.outcome === "failed" && check.message).toContain(ACCOUNT);
    expect(check.outcome === "failed" && check.message).toContain(
      "Account Settings: Read",
    );
  });

  it("tells expired, disabled and not-yet-valid apart", async ({ expect }) => {
    const cases = [
      [{ status: "expired" }, /expired/],
      [{ status: "disabled" }, /disabled/],
      [
        { status: "active", not_before: "2099-01-01T00:00:00Z" },
        /not valid before/,
      ],
    ] as const;

    for (const [result, expected] of cases) {
      ctx.probes.reset().identity(result as Record<string, unknown>);

      const check = await ctx.service.check({
        accountId: ACCOUNT,
        token: USER_TOKEN,
      });

      // Three sentences, none of which is a missing permission: a person
      // told "add a permission" to a revoked token looks in the wrong place.
      expect(check.outcome).toBe("failed");
      expect(check.outcome === "failed" && check.message).toMatch(expected);
    }
  });

  it("keeps the expiry the verify endpoint reports", async ({ expect }) => {
    ctx.probes.identity({
      status: "active",
      expires_on: "2030-01-01T00:00:00Z",
    });

    const check = await ctx.service.check({
      accountId: ACCOUNT,
      token: USER_TOKEN,
    });

    expect(check).toEqual({
      outcome: "passed",
      expiresAt: "2030-01-01T00:00:00Z",
    });
  });

  it("answers inconclusive for a 429, a 5xx and a dead connection", async ({
    expect,
  }) => {
    for (const status of [0, 429, 500, 503]) {
      ctx.probes.reset().unreachable("/d1/database", status);

      const check = await ctx.service.check({
        accountId: ACCOUNT,
        token: USER_TOKEN,
      });

      // None of these is evidence about the token. Reading any of them as
      // "invalid" is how a Cloudflare outage becomes a fleet of dead
      // hosts and an email to every owner.
      expect(check).toEqual({
        outcome: "inconclusive",
        message: HostCloudflareService.UNREACHABLE,
      });
    }
  });
});
