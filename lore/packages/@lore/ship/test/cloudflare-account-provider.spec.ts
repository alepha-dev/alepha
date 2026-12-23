import { AccountProviderRegistry } from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  CloudflareAccountProvider,
  CloudflareProbeService,
  LoreShipApi,
} from "../src/api/index.ts";
import { MemoryCloudflareProbeService } from "../src/testing/index.ts";

/**
 * The `cloudflare` account provider (#Q4959): what each capability proves
 * about a token, and how Cloudflare's answers become an account's status.
 */
const CF = "0123456789abcdef0123456789abcdef";
const ZONE = "abcdefabcdefabcdefabcdefabcdefab";
const OTHER_ZONE = "fedcbafedcbafedcbafedcbafedcbafe";

/**
 * Answers each call after a turn of the event loop, and `slow` ones later
 * still, noting which calls were in flight together.
 */
class OverlapCloudflareProbeService extends MemoryCloudflareProbeService {
  /**
   * The calls, one list per run of overlapping ones.
   */
  public readonly waves: string[][] = [];
  /**
   * Path suffixes answered after every other.
   */
  public readonly slow: string[] = [];
  protected wave: string[] = [];
  protected inFlight = 0;

  protected async track<T>(path: string, answer: () => Promise<T>): Promise<T> {
    if (this.inFlight === 0) {
      this.wave = [];
      this.waves.push(this.wave);
    }
    this.wave.push(path);
    this.inFlight += 1;
    try {
      await new Promise((resolve) =>
        setTimeout(resolve, this.slow.some((it) => path.endsWith(it)) ? 20 : 1),
      );
      return await answer();
    } finally {
      this.inFlight -= 1;
    }
  }

  override get(path: string, token: string) {
    return this.track(path, () => super.get(path, token));
  }

  override request(
    ...args: Parameters<MemoryCloudflareProbeService["request"]>
  ) {
    return this.track(`${args[0]} ${args[1]}`, () => super.request(...args));
  }
}

describe("the cloudflare account provider", () => {
  let alepha: Alepha;
  let probe: OverlapCloudflareProbeService;
  let provider: CloudflareAccountProvider;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with({
      provide: CloudflareProbeService,
      use: OverlapCloudflareProbeService,
    });
    alepha.with(LoreShipApi);
    await alepha.start();
    probe = alepha.inject(
      CloudflareProbeService,
    ) as OverlapCloudflareProbeService;
    provider = alepha.inject(CloudflareAccountProvider);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const verify = (
    capabilities: string[],
    config: Record<string, unknown> = {},
    secret = "a-cloudflare-user-token-0001",
  ) =>
    provider.verify({
      secret,
      config: { accountId: CF, ...config },
      capabilities,
    } as never);

  it("registers itself for deploy and ingress, with a required secret", ({
    expect,
  }) => {
    const registered = alepha
      .inject(AccountProviderRegistry)
      .require("cloudflare");
    expect(registered.capabilities).toEqual(["deploy", "ingress"]);
    expect(registered.secret).toBe("required");
  });

  it("reads the account's name, its workers.dev subdomain and the token's expiry", async ({
    expect,
  }) => {
    probe.answers.set("/user/tokens/verify", {
      ok: true,
      status: 200,
      errors: [],
      result: { status: "active", expires_on: "2030-01-01T00:00:00Z" },
    });
    probe.answers.set("/workers/subdomain", {
      ok: true,
      status: 200,
      errors: [],
      result: { subdomain: "acme" },
    });
    probe.answers.set(`/accounts/${CF}`, {
      ok: true,
      status: 200,
      errors: [],
      result: { name: "Acme" },
    });

    const verified = await verify(["deploy"]);

    expect(verified).toEqual({
      status: "active",
      expiresAt: "2030-01-01T00:00:00Z",
      config: { accountName: "Acme", subdomain: "acme" },
    });
  });

  it("asks an account-owned token at the account's own verify endpoint", async ({
    expect,
  }) => {
    await verify(["deploy"], {}, "cfat_an-account-owned-token-0001");

    expect(probe.calls).toContain(`/accounts/${CF}/tokens/verify`);
    expect(probe.calls).not.toContain("/user/tokens/verify");
  });

  it("probes only what the capabilities need", async ({ expect }) => {
    await verify(["ingress"]);

    expect(probe.calls.some((it) => it.endsWith("/workers/scripts"))).toBe(
      false,
    );
    expect(probe.calls.some((it) => it.includes("/cfd_tunnel"))).toBe(true);
  });

  it("is invalid when a deploy permission is missing", async ({ expect }) => {
    probe.answers.set("/queues", {
      ok: false,
      status: 403,
      errors: [10000],
    });

    const verified = await verify(["deploy"]);

    expect(verified.status).toBe("invalid");
    expect(verified.message).toMatch(/Queues/);
  });

  it("runs the permission probes together after the identity, then the subdomain and the zones, each endpoint once (#Q6224)", async ({
    expect,
  }) => {
    const verified = await verify(["deploy", "ingress"], {
      zones: [{ id: ZONE }, { id: OTHER_ZONE }],
    });

    expect(verified.status).toBe("active");
    expect(probe.waves[0]).toEqual(["/user/tokens/verify"]);
    expect(probe.waves[1]).toEqual([
      `/accounts/${CF}`,
      `/accounts/${CF}/workers/scripts`,
      `/accounts/${CF}/d1/database`,
      `/accounts/${CF}/storage/kv/namespaces`,
      `/accounts/${CF}/r2/buckets`,
      `/accounts/${CF}/queues`,
      `/accounts/${CF}/cfd_tunnel?per_page=1`,
      `/accounts/${CF}/alerting/v3/policies`,
    ]);
    expect(probe.waves[2]!.slice(0, 3)).toEqual([
      `/accounts/${CF}/workers/subdomain`,
      `GET /zones/${ZONE}/dns_records?per_page=1`,
      `GET /zones/${OTHER_ZONE}/dns_records?per_page=1`,
    ]);
    expect(probe.calls.filter((it) => it === `/accounts/${CF}`)).toHaveLength(
      1,
    );
  });

  it("asks nothing more once the identity is refused", async ({ expect }) => {
    probe.answers.set("/user/tokens/verify", {
      ok: false,
      status: 401,
      errors: [1000],
    });

    expect((await verify(["deploy", "ingress"])).status).toBe("invalid");
    expect(probe.calls).toEqual(["/user/tokens/verify"]);
  });

  it("names the first failing probe of the table, whichever answers first", async ({
    expect,
  }) => {
    const refused = { ok: false, status: 403, errors: [10000] };
    const unreachable = { ok: false, status: 429, errors: [] };
    probe.slow.push("/d1/database");

    probe.answers.set("/d1/database", refused);
    probe.answers.set("/queues", refused);
    expect(await verify(["deploy"])).toEqual({
      status: "invalid",
      message:
        'This token cannot reach D1 on this account. Add "D1: Edit" to it and try again.',
    });

    // A refusal before an unanswered probe is still a refusal, and an
    // unanswered probe before a refusal still says nothing of the token.
    probe.answers.set("/queues", unreachable);
    expect((await verify(["deploy"])).status).toBe("invalid");
    probe.answers.set("/d1/database", unreachable);
    probe.answers.set("/queues", refused);
    expect((await verify(["deploy"])).status).toBe("inconclusive");
  });

  it("names the first refusing zone of the config", async ({ expect }) => {
    for (const zone of [ZONE, OTHER_ZONE]) {
      probe.replies.set(`GET /zones/${zone}/dns_records`, {
        ok: false,
        status: 403,
        errors: [10000],
      });
    }
    probe.slow.push(`/zones/${ZONE}/dns_records?per_page=1`);

    const verified = await verify(["ingress"], {
      zones: [
        { id: ZONE, name: "acme.test" },
        { id: OTHER_ZONE, name: "other.test" },
      ],
    });

    expect(verified.message).toMatch(/cannot edit DNS in acme\.test/);
  });

  it("is inconclusive, not invalid, when Cloudflare cannot be asked", async ({
    expect,
  }) => {
    probe.answers.set("/user/tokens/verify", {
      ok: false,
      status: 429,
      errors: [],
    });

    expect((await verify(["deploy"])).status).toBe("inconclusive");
  });

  it("reads 10007 on the subdomain as none registered, not a refusal", async ({
    expect,
  }) => {
    probe.answers.set("/workers/subdomain", {
      ok: false,
      status: 404,
      errors: [10007],
    });

    const verified = await verify(["deploy"]);

    expect(verified.status).toBe("active");
    expect(verified.config?.subdomain).toBeUndefined();
  });

  it("is invalid for ingress when a zone refuses a DNS edit", async ({
    expect,
  }) => {
    probe.replies.set(`GET /zones/${ZONE}/dns_records`, {
      ok: false,
      status: 403,
      errors: [10000],
    });

    const verified = await verify(["ingress"], {
      zones: [{ id: ZONE, name: "acme.test" }],
    });

    expect(verified.status).toBe("invalid");
    expect(verified.message).toMatch(/cannot edit DNS in acme\.test/);
  });

  it("refuses a config with no Cloudflare account id", ({ expect }) => {
    expect(() => provider.configOf({})).toThrow(/32 hexadecimal/);
  });
});
