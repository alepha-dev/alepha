import { AccountService, ProjectController } from "@lore/core/api";
import { accounts } from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  DeployAccountCredentialJobs,
  CloudflareProbeService,
  LoreShipApi,
} from "../src/api/index.ts";
import { MemoryCloudflareProbeService } from "../src/testing/index.ts";

/**
 * The nightly re-check of every Cloudflare account token (#Q5229): the
 * fan-out pushes one job per account that is not revoked, and each asks
 * Cloudflare through `AccountService.reverify`.
 *
 * ⚠️ The per-account work is queued, so every assertion first waits for a
 * positive signal: the account's `lastVerifiedAt` moving past the value it
 * had when the sweep was triggered.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });
const CF = "0123456789abcdef0123456789abcdef";

class TestRows {
  public readonly accounts = $repository(accounts);
}

const waitFor = async <T>(
  read: () => Promise<T>,
  predicate: (value: T) => boolean,
  label: string,
  timeout = 5_000,
): Promise<T> => {
  const deadline = Date.now() + timeout;
  let last = await read();
  while (Date.now() < deadline) {
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 10));
    last = await read();
  }
  if (predicate(last)) return last;
  throw new Error(`waitFor: ${label} did not hold within ${timeout}ms`);
};

describe("the nightly cloudflare account re-check", () => {
  let alepha: Alepha;
  let probe: MemoryCloudflareProbeService;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with({
      provide: CloudflareProbeService,
      use: MemoryCloudflareProbeService,
    });
    alepha.with(LoreShipApi);
    alepha.with(TestRows);
    await alepha.start();
    probe = alepha.inject(
      CloudflareProbeService,
    ) as MemoryCloudflareProbeService;
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const anAccount = async (name: string) => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const user = (
      await alepha
        .inject(AdminUserController)
        .createUser.fetch(
          { body: { ...fake, roles: ["user"] } },
          { user: adminUser },
        )
    ).data;
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch(
          { body: { title: `Sweep ${crypto.randomUUID().slice(0, 8)}` } },
          { user },
        )
    ).data;
    const created = await alepha.inject(AccountService).create(
      project.id,
      {
        name,
        provider: "cloudflare",
        capabilities: ["deploy"],
        config: { accountId: CF },
        secret: `cf-token-for-the-sweep-${name}`,
      } as never,
      user as never,
    );
    return { id: created.id as string, projectId: project.id };
  };

  const rowOf = async (id: string) =>
    alepha.inject(TestRows).accounts.getById(id);

  it("re-checks every account that is not revoked, and marks a narrowed token invalid", async ({
    expect,
  }) => {
    const kept = await anAccount("cf-kept");
    const other = await anAccount("cf-other");
    const revoked = await anAccount("cf-revoked");
    await alepha
      .inject(TestRows)
      .accounts.updateById(revoked.id, { revokedAt: new Date().toISOString() });
    const before = await rowOf(kept.id);
    const revokedBefore = await rowOf(revoked.id);
    expect(before.status).toBe("active");

    // The token has lost a deploy permission at Cloudflare since it was saved.
    probe.refuse("/queues");
    await alepha
      .inject(DeployAccountCredentialJobs)
      .recheckCloudflareAccounts.trigger();

    const after = await waitFor(
      () => rowOf(kept.id),
      (row) => row.status === "invalid",
      "the sweep marked the account invalid",
    );
    expect(after.statusMessage).toMatch(/Queues/);
    await waitFor(
      () => rowOf(other.id),
      (row) => row.status === "invalid",
      "the sweep re-checked the second account too",
    );
    expect((await rowOf(revoked.id)).lastVerifiedAt).toBe(
      revokedBefore.lastVerifiedAt,
    );
  });
});
