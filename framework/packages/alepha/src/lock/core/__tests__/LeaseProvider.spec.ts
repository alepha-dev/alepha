import { Alepha, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  AlephaLock,
  LeaseLostError,
  LeaseProvider,
  LockAcquireError,
  LockProvider,
  MemoryLockProvider,
} from "alepha/lock";
import { describe, it } from "vitest";

/**
 * A backend that can stop answering renewals, the way a cut network does.
 */
class UnreliableLockProvider extends MemoryLockProvider {
  public renewal: "ok" | "throws" | "hangs" = "ok";
  public sets = 0;

  public override async set(
    ...args: Parameters<MemoryLockProvider["set"]>
  ): Promise<string> {
    this.sets++;
    return super.set(...args);
  }

  public override async renewIfOwner(
    ...args: Parameters<MemoryLockProvider["renewIfOwner"]>
  ): Promise<boolean> {
    if (this.renewal === "throws") throw new AlephaError("connection lost");
    if (this.renewal === "hangs") return new Promise(() => {});
    return super.renewIfOwner(...args);
  }
}

class TestLeaseProvider extends LeaseProvider {
  public waiting(): number {
    return this.lines.size;
  }
}

const boot = async () => {
  const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
    .with({ provide: LockProvider, use: UnreliableLockProvider })
    .with({ provide: LeaseProvider, use: TestLeaseProvider })
    .with(AlephaLock);
  await alepha.start();
  return {
    alepha,
    leases: alepha.inject(TestLeaseProvider),
    lock: alepha.inject(UnreliableLockProvider),
    dateTime: alepha.inject(DateTimeProvider),
  };
};

describe("LeaseProvider", () => {
  it("queues the callers of one process without polling the backend", async ({
    expect,
  }) => {
    const { leases, lock, dateTime } = await boot();
    await Promise.all(
      Array.from({ length: 4 }, () =>
        leases.run("key", () => dateTime.wait(60)),
      ),
    );
    expect(lock.sets).toBe(4);
    expect(leases.waiting()).toBe(0);
  });

  it("keeps the line when a caller in the middle gives up", async ({
    expect,
  }) => {
    const { leases } = await boot();
    const first = await leases.acquire("key");
    const second = leases.acquire("key", { wait: 20 });
    const third = leases.acquire("key");
    await expect(second).rejects.toThrow(LockAcquireError);

    let entered = false;
    void third.then(() => {
      entered = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(entered).toBe(false);

    await first.release();
    await (await third).release();
    expect(leases.waiting()).toBe(0);
  });

  it("stops waiting when the caller's signal aborts", async ({ expect }) => {
    const { leases, lock } = await boot();
    const reason = new AlephaError("the client left");

    // Behind a caller of this process.
    const held = await leases.acquire("local");
    const local = new AbortController();
    const waiting = leases.acquire("local", { signal: local.signal });
    local.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    await held.release();

    // Behind another instance.
    await lock.set("remote", "somebody,now", true, 30_000);
    const remote = new AbortController();
    const contending = leases.acquire("remote", { signal: remote.signal });
    setTimeout(() => remote.abort(reason), 10);
    await expect(contending).rejects.toBe(reason);
    expect(leases.waiting()).toBe(0);
  });

  it.each(["throws", "hangs"] as const)(
    "is lost at its ttl when renewing %s, and lets the next caller in",
    async (renewal) => {
      const { leases, lock } = await boot();
      const lease = await leases.acquire("key", { ttl: 120, renewEvery: 30 });
      const next = leases.acquire("key", { ttl: 5_000 });
      lock.renewal = renewal;

      const got = await next;
      if (!(lease.signal.reason instanceof LeaseLostError)) {
        throw new AlephaError("the first lease was not told it is lost");
      }
      await lease.release();
      if (!(await lock.get("key"))?.startsWith(got.id)) {
        throw new AlephaError("the late release took the next holder's key");
      }
      await got.release();
    },
  );

  it("does not abort its signal on a normal release, however often", async ({
    expect,
  }) => {
    const { leases, lock } = await boot();
    const lease = await leases.acquire("key");
    await lease.release();
    await lease.release();
    expect(lease.signal.aborted).toBe(false);
    expect(await lock.get("key")).toBeUndefined();
  });
});
