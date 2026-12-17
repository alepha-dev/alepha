import { randomUUID } from "node:crypto";

import { $inject, $pipeline, Alepha, type Service } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  $lock,
  AlephaLock,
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
