import { Alepha, z } from "alepha";
import type { DurationLike } from "alepha/datetime";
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
}

/**
 * A migration that lasts several times the lease's ttl.
 */
class SlowParameterProvider extends ParameterProvider {
  protected override readonly migrateLeaseTtl: DurationLike = 90;
  public static log: string[] = [];
  public static during?: () => Promise<void>;

  protected override async doLoad(name: string): Promise<void> {
    SlowParameterProvider.log.push("in");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await SlowParameterProvider.during?.();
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
    SlowParameterProvider.log = [];
    const instances = await Promise.all([boot(), boot()]);

    expect(SlowParameterProvider.log).toEqual(["in", "out", "in", "out"]);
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
