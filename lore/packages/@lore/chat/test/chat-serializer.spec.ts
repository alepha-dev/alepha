import { Alepha, AlephaError } from "alepha";
import {
  AlephaLock,
  LeaseProvider,
  LockProvider,
  MemoryLockProvider,
} from "alepha/lock";
import { describe, it } from "vitest";

import { ChatSerializer } from "../src/api/services/ChatSerializer.ts";

/**
 * One lock store for every app of this file, as Redis is for Lore's replicas.
 */
class SharedLockProvider extends MemoryLockProvider {
  protected static readonly shared: Record<string, string> = {};
  protected static readonly timeouts: MemoryLockProvider["storeTimeout"] = {};
  protected override store = SharedLockProvider.shared;
  protected override storeTimeout = SharedLockProvider.timeouts;
}

class BrokenLeaseProvider extends LeaseProvider {
  public override async acquire(): Promise<never> {
    throw new AlephaError("Redis is down");
  }
}

const boot = async (configure?: (alepha: Alepha) => void) => {
  const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } }).with({
    provide: LockProvider,
    use: SharedLockProvider,
  });
  configure?.(alepha);
  alepha.with(AlephaLock);
  const serializer = alepha.inject(ChatSerializer);
  await alepha.start();
  return serializer;
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("ChatSerializer (#Q6424)", () => {
  it("runs one conversation's work one at a time across two replicas, and two conversations together", async ({
    expect,
  }) => {
    const [a, b] = [await boot(), await boot()];
    const inside: Record<string, number> = {};
    const most: Record<string, number> = {};
    let total = 0;
    let together = 0;
    const work = (key: string) => async () => {
      inside[key] = (inside[key] ?? 0) + 1;
      most[key] = Math.max(most[key] ?? 0, inside[key]);
      together = Math.max(together, ++total);
      await pause(30);
      inside[key]--;
      total--;
    };
    await Promise.all(
      [a, b, a, b].flatMap((replica) => [
        replica.run(replica, "one", work("one")),
        replica.run(replica, "two", work("two")),
      ]),
    );
    expect(most).toEqual({ one: 1, two: 1 });
    expect(together).toBe(2);
  });

  it("runs the work all the same when no lease can be had", async ({
    expect,
  }) => {
    const serializer = await boot((alepha) =>
      alepha.with({ provide: LeaseProvider, use: BrokenLeaseProvider }),
    );
    await expect(
      serializer.run(serializer, "one", async () => "ran"),
    ).resolves.toBe("ran");
  });

  it("keeps the order inside one process when no lease can be had", async ({
    expect,
  }) => {
    const serializer = await boot((alepha) =>
      alepha.with({ provide: LeaseProvider, use: BrokenLeaseProvider }),
    );
    const seen: string[] = [];
    const work = (name: string, fails = false) =>
      serializer.run(serializer, "one", async () => {
        seen.push(`${name} in`);
        await pause(10);
        seen.push(`${name} out`);
        if (fails) throw new AlephaError("the work failed");
      });
    await Promise.allSettled([work("a"), work("b", true), work("c")]);
    expect(seen).toEqual(["a in", "a out", "b in", "b out", "c in", "c out"]);
  });

  it("settles once an owner's work is done, failed work included", async ({
    expect,
  }) => {
    const serializer = await boot();
    const owner = {};
    let done = false;
    const failing = serializer.run(owner, "one", async () => {
      await pause(20);
      done = true;
      throw new AlephaError("the work failed");
    });
    failing.catch(() => undefined);
    await serializer.settled(owner);
    expect(done).toBe(true);
    await expect(failing).rejects.toThrow("the work failed");
  });
});
