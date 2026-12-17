import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaLock, LockProvider } from "alepha/lock";
import { ServiceUnavailableError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { GitRepoLock } from "../src/api/services/GitRepoLock.ts";

describe("GitRepoLock", () => {
  let alepha: Alepha;
  let repoLock: GitRepoLock;
  let lockProvider: LockProvider;
  let dt: DateTimeProvider;

  beforeEach(async () => {
    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with(AlephaLock)
      .with(GitRepoLock);
    await alepha.start();
    repoLock = alepha.inject(GitRepoLock);
    lockProvider = alepha.inject(LockProvider);
    dt = alepha.inject(DateTimeProvider);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("serializes concurrent writers without overlap", async ({ expect }) => {
    const ref = crypto.randomUUID();
    const events: string[] = [];

    await Promise.all([
      repoLock.withLock(ref, async () => {
        events.push("start:1");
        await dt.wait(40);
        events.push("end:1");
      }),
      repoLock.withLock(ref, async () => {
        events.push("start:2");
        await dt.wait(20);
        events.push("end:2");
      }),
    ]);

    expect([
      ["start:1", "end:1", "start:2", "end:2"],
      ["start:2", "end:2", "start:1", "end:1"],
    ]).toContainEqual(events);
  });

  it("throws 503 ServiceUnavailableError when contention exceeds waitMs", async ({
    expect,
  }) => {
    const ref = crypto.randomUUID();
    const lease = await repoLock.acquire(ref, { ttlMs: 5_000, waitMs: 1_000 });
    try {
      await expect(
        repoLock.acquire(ref, { ttlMs: 5_000, waitMs: 80 }),
      ).rejects.toThrow(ServiceUnavailableError);
    } finally {
      await lease.release();
    }
  });

  it("renews the lease via renewIfOwner while held past initial TTL", async ({
    expect,
  }) => {
    const ref = crypto.randomUUID();
    const lease = await repoLock.acquire(ref, {
      ttlMs: 120,
      heartbeatMs: 40,
      waitMs: 500,
    });
    try {
      // Hold well beyond the 120ms initial TTL so heartbeat renewal keeps it alive.
      await dt.wait(260);
      const stored = await lockProvider.get(lease.key);
      expect(stored).toContain(lease.ownerId);

      // A contender is still blocked because the lease was renewed.
      await expect(
        repoLock.acquire(ref, { ttlMs: 200, waitMs: 60 }),
      ).rejects.toThrow(ServiceUnavailableError);
    } finally {
      await lease.release();
    }

    // After release, the lock is immediately free.
    const next = await repoLock.acquire(ref, { ttlMs: 500, waitMs: 100 });
    await next.release();
  });

  it("never deletes another holder's lock on late release", async ({
    expect,
  }) => {
    const ref = crypto.randomUUID();
    const leaseA = await repoLock.acquire(ref, {
      ttlMs: 5_000,
      heartbeatMs: 2_000,
    });

    // Simulate lock expiring and another replica taking ownership.
    await lockProvider.del(leaseA.key);
    const leaseB = await repoLock.acquire(ref, {
      ttlMs: 5_000,
      heartbeatMs: 2_000,
    });

    await leaseA.release();
    const stored = await lockProvider.get(leaseB.key);
    expect(stored).toContain(leaseB.ownerId);

    await leaseB.release();
  });
});
