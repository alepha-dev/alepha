import { $inject, Alepha, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { LockProvider, MemoryLockProvider } from "alepha/lock";
import { AlephaSecurity } from "alepha/security";
import { describe, it } from "vitest";

import { AlephaApiParameters } from "../index.ts";
import { $parameter } from "../primitives/$parameter.ts";
import { ParameterProvider } from "../services/ParameterProvider.ts";

const KEY = "parameter:migrate:app.flags";

/**
 * One lock store for every container of this file, as Redis is.
 */
class SharedLockProvider extends MemoryLockProvider {
  protected static readonly shared: Record<string, string> = {};
  protected static readonly timeouts: MemoryLockProvider["storeTimeout"] = {};
  protected override store = SharedLockProvider.shared;
  protected override storeTimeout = SharedLockProvider.timeouts;

  /**
   * How many times an instance asked for a key somebody else holds.
   */
  public static refused = 0;

  public override async set(
    key: string,
    value: string,
    nx?: boolean,
    px?: number,
  ): Promise<string> {
    const held = await super.set(key, value, nx, px);
    if (held !== value) SharedLockProvider.refused++;
    return held;
  }
}

/**
 * A migration a spec holds open, and dates: it lasts as long as `during`
 * says on this instance's own clock, whatever the machine's load.
 */
class SlowParameterProvider extends ParameterProvider {
  protected readonly clock = $inject(DateTimeProvider);
  public static log: string[] = [];
  public static during?: (clock: DateTimeProvider) => Promise<void>;

  protected override async doLoad(name: string): Promise<void> {
    SlowParameterProvider.log.push("in");
    await SlowParameterProvider.during?.(this.clock);
    await super.doLoad(name);
    SlowParameterProvider.log.push("out");
  }
}

class FeatureFlags {
  public readonly flags = $parameter({
    name: "app.flags",
    schema: z.object({ maxUploads: z.integer() }),
    default: { maxUploads: 10 },
  });
}

const boot = async () => {
  const alepha = Alepha.create({
    env: { DATABASE_URL: "sqlite://:memory:", LOG_LEVEL: "error" },
  })
    .with({ provide: LockProvider, use: SharedLockProvider })
    .with({ provide: ParameterProvider, use: SlowParameterProvider })
    .with(AlephaSecurity)
    .with(AlephaApiParameters)
    .with(FeatureFlags);
  await alepha.start();
  return alepha;
};

describe("parameter boot migration lease", () => {
  it("keeps a second instance out of a migration longer than the ttl", async ({
    expect,
  }) => {
    const { log } = SlowParameterProvider;
    SlowParameterProvider.during = async (clock) => {
      if (log.length > 1) return;
      // Three times the 30 s ttl, in steps of the renewal's period: without
      // a renewal the key lapses at the third one.
      for (let step = 0; step < 9; step++) await clock.travel([10, "seconds"]);
      // Then the other instance asks again. It is refused, or it gets in.
      const before = SharedLockProvider.refused;
      while (SharedLockProvider.refused === before && log.length === 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const instances = await Promise.all([boot(), boot()]).finally(() => {
      SlowParameterProvider.during = undefined;
    });

    expect(log).toEqual(["in", "out", "in", "out"]);
    const lock = instances[0].inject(LockProvider);
    expect(await lock.get(KEY)).toBeUndefined();
    for (const alepha of instances) await alepha.stop();
  });

  it("does not delete the lock another holder took meanwhile", async ({
    expect,
  }) => {
    const other = Alepha.create().with({
      provide: LockProvider,
      use: SharedLockProvider,
    });
    const lock = other.inject(LockProvider);
    SlowParameterProvider.during = async () => {
      await lock.del(KEY);
      await lock.set(KEY, "other,now", true, 30_000);
    };
    try {
      const alepha = await boot();
      expect(await lock.get(KEY)).toBe("other,now");
      await alepha.stop();
    } finally {
      SlowParameterProvider.during = undefined;
      await lock.del(KEY);
    }
  });
});
