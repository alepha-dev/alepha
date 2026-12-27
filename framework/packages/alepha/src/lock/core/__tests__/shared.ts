import { randomUUID } from "node:crypto";

import { $inject, $pipeline, Alepha, AlephaError, type Service } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  $lock,
  AlephaLock,
  LeaseLostError,
  LeaseProvider,
  LockAcquireError,
  LockProvider,
  MemoryLockProvider,
} from "alepha/lock";
import { expect } from "vitest";

export const store: Record<string, string> = {};
export class SharedLockProvider extends MemoryLockProvider {
  store: Record<string, string> = store;
}

export const testLockBasic = async (
  provider: Service<LockProvider>,
): Promise<void> => {
  const state: Record<string, string> = {};
  const lockName = `test-lock-basic-${randomUUID()}`;
  class TestLock {
    lock = $inject(LockProvider);
    dt = $inject(DateTimeProvider);
    stack = () => state.stack;
    migrate = $pipeline({
      use: [$lock({ name: lockName })],
      handler: async () => {
        await this.dt.wait([50, "milliseconds"]);
        state.stack = state.stack ? `${state.stack}A` : "A";
      },
    });
  }

  const prefix = randomUUID();

  const createApp = async () => {
    // One namespace per run: on Redis the provider keys every lock with it.
    return Alepha.create({ env: { APP_NAME: prefix } })
      .with({
        provide: LockProvider,
        use: provider,
      })
      .with(AlephaLock)
      .with(TestLock)
      .start()
      .then((a) => a.inject(TestLock));
  };

  const app1 = await createApp();
  const app2 = await createApp();
  const app3 = await createApp();

  const results = await Promise.allSettled([
    app1.migrate(),
    app2.migrate(),
    app3.migrate(),
  ]);

  // One caller enters, the two others are refused rather than queued.
  expect(results.filter((it) => it.status === "fulfilled")).toHaveLength(1);
  for (const result of results.filter((it) => it.status === "rejected")) {
    expect((result as PromiseRejectedResult).reason).toBeInstanceOf(
      LockAcquireError,
    );
  }
  expect(app1.stack()).toBe("A");
};

export const testDelIfOwner = async (
  provider: Service<LockProvider>,
): Promise<void> => {
  const alepha = Alepha.create()
    .with({ provide: LockProvider, use: provider })
    .with(AlephaLock);
  const lock = alepha.inject(LockProvider);
  await alepha.start();

  const key = `del-if-owner-${randomUUID()}`;
  await lock.set(key, "owner-1,2026-01-01T00:00:00Z", true, 30_000);

  // Wrong owner: must be a no-op, since a holder whose lock already expired must
  // not delete the next holder's lock.
  await lock.delIfOwner(key, "owner-2");
  expect(await lock.get(key)).toContain("owner-1");

  // Right owner: deletes.
  await lock.delIfOwner(key, "owner-1");
  expect(await lock.get(key)).toBeUndefined();
};

export const testRenewIfOwner = async (
  provider: Service<LockProvider>,
): Promise<void> => {
  const alepha = Alepha.create()
    .with({ provide: LockProvider, use: provider })
    .with(AlephaLock);
  const lock = alepha.inject(LockProvider);
  await alepha.start();

  const key = `renew-if-owner-${randomUUID()}`;
  // Absent key returns false.
  expect(await lock.renewIfOwner(key, "owner-1", 5000)).toBe(false);

  await lock.set(key, "owner-1,2026-01-01T00:00:00Z", true, 500);

  // Wrong owner returns false and leaves the lock alone.
  expect(await lock.renewIfOwner(key, "owner-2", 5000)).toBe(false);
  expect(await lock.get(key)).toContain("owner-1");

  // Right owner returns true and keeps the value alive past the initial TTL.
  expect(await lock.renewIfOwner(key, "owner-1", 5000)).toBe(true);
  expect(await lock.get(key)).toContain("owner-1");

  await lock.delIfOwner(key, "owner-1");
};

export const testLockWait = async (
  provider: Service<LockProvider>,
): Promise<void> => {
  let count = 0;
  let inside = 0;
  let maxInside = 0;

  // One key per invocation, shared by the three apps below, so a run killed
  // mid-handler cannot leave a lock behind in the shared redis container.
  const lockName = `test-lock-wait-${randomUUID()}`;

  class TestLockWait {
    dt = $inject(DateTimeProvider);

    migrateLock = $pipeline({
      use: [$lock({ name: lockName, wait: true })],
      handler: async () => {
        count++;
        inside++;
        maxInside = Math.max(maxInside, inside);
        // Longer than the 500 ms poll of `$lock`, so a waiter polls while a
        // holder is still inside.
        await this.dt.wait([700, "milliseconds"]);
        inside--;
      },
    });
  }

  const createApp = async () => {
    const app = Alepha.create().with({
      provide: LockProvider,
      use: provider,
    });
    app.with(TestLockWait);
    return app.start().then(() => app.inject(TestLockWait));
  };

  const app1 = await createApp();
  const app2 = await createApp();
  const app3 = await createApp();

  await Promise.all([
    app1.migrateLock(),
    app2.migrateLock(),
    app3.migrateLock(),
  ]);

  // Mutual exclusion: the three calls start together, and no two handlers
  // are ever inside at once.
  expect(maxInside).toBe(1);

  // And nobody is refused: with `wait: true` a contended caller polls until
  // the holder releases, so all three run.
  expect(count).toBe(3);
};

/**
 * Instances sharing one lock store, each with a line of callers of its own.
 */
const createLeases = async (
  provider: Service<LockProvider>,
  count: number,
): Promise<Array<{ leases: LeaseProvider; lock: LockProvider }>> => {
  const env = { APP_NAME: randomUUID() };
  return Promise.all(
    Array.from({ length: count }, async () => {
      const alepha = Alepha.create({ env })
        .with({ provide: LockProvider, use: provider })
        .with(AlephaLock);
      await alepha.start();
      return {
        leases: alepha.inject(LeaseProvider),
        lock: alepha.inject(LockProvider),
      };
    }),
  );
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const testLeaseContention = async (
  provider: Service<LockProvider>,
): Promise<void> => {
  const [a, b] = await createLeases(provider, 2);
  const key = `lease-contention-${randomUUID()}`;
  let inside = 0;
  let maxInside = 0;
  const order: string[] = [];
  const work = (name: string) => async () => {
    inside++;
    maxInside = Math.max(maxInside, inside);
    await pause(20);
    order.push(name);
    inside--;
  };

  await Promise.all([
    a.leases.run(key, work("a1")),
    a.leases.run(key, work("a2")),
    b.leases.run(key, work("b1")),
    a.leases.run(key, work("a3")),
    b.leases.run(key, work("b2")),
  ]);

  expect(maxInside).toBe(1);
  // First come, first served inside one instance.
  expect(order.filter((it) => it.startsWith("a"))).toEqual(["a1", "a2", "a3"]);
  expect(order.filter((it) => it.startsWith("b"))).toEqual(["b1", "b2"]);

  // Past `wait` a caller is refused, on the holder's instance and on another,
  // and its place in line does not hold the next one back.
  const lease = await a.leases.acquire(key);
  for (const { leases } of [a, b]) {
    await expect(leases.acquire(key, { wait: 0 })).rejects.toThrow(
      LockAcquireError,
    );
    await expect(leases.acquire(key, { wait: 60 })).rejects.toThrow(
      LockAcquireError,
    );
  }
  await lease.release();
  await (await a.leases.acquire(key, { wait: 0 })).release();
  await (await b.leases.acquire(key, { wait: 0 })).release();
};

export const testLeaseRenewal = async (
  provider: Service<LockProvider>,
): Promise<void> => {
  const [a, b] = await createLeases(provider, 2);
  const key = `lease-renewal-${randomUUID()}`;

  await a.leases.run(
    key,
    async (lease) => {
      // Well past the 300 ms the key was taken for.
      await pause(900);
      expect(await a.lock.get(key)).toContain(lease.id);
      expect(lease.signal.aborted).toBe(false);
      await expect(b.leases.acquire(key, { wait: 0 })).rejects.toThrow(
        LockAcquireError,
      );
    },
    { ttl: 300, renewEvery: 50 },
  );

  expect(await a.lock.get(key)).toBeUndefined();
};

export const testLeaseLost = async (
  provider: Service<LockProvider>,
): Promise<void> => {
  const [a, b] = await createLeases(provider, 2);
  const key = `lease-lost-${randomUUID()}`;

  const lost = await a.leases.acquire(key, { ttl: 300, renewEvery: 50 });
  await a.lock.del(key);
  const next = await b.leases.acquire(key, { wait: 0 });

  await new Promise<void>((resolve) => {
    lost.signal.addEventListener("abort", () => resolve(), { once: true });
    if (lost.signal.aborted) resolve();
  });
  expect(lost.signal.reason).toBeInstanceOf(LeaseLostError);

  // The late release leaves the key to the one that holds it now.
  await lost.release();
  expect(await b.lock.get(key)).toContain(next.id);
  expect(next.signal.aborted).toBe(false);
  await next.release();
  expect(await b.lock.get(key)).toBeUndefined();
};

export const testLeaseThrow = async (
  provider: Service<LockProvider>,
): Promise<void> => {
  const [a, b] = await createLeases(provider, 2);
  const key = `lease-throw-${randomUUID()}`;

  const failing = a.leases.run(key, async () => {
    await pause(20);
    throw new AlephaError("the function failed");
  });
  const behind = a.leases.run(key, () => "ran");

  await expect(failing).rejects.toThrow("the function failed");
  await expect(behind).resolves.toBe("ran");
  await expect(b.leases.run(key, () => "ran", { wait: 0 })).resolves.toBe(
    "ran",
  );
};
