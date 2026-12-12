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

describe("the cloudflare account provider", () => {
  let alepha: Alepha;
  let probe: MemoryCloudflareProbeService;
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
      use: MemoryCloudflareProbeService,
    });
    alepha.with(LoreShipApi);
    await alepha.start();
    probe = alepha.inject(
      CloudflareProbeService,
    ) as MemoryCloudflareProbeService;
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
