import { $module } from "alepha";
import { RedisActivation } from "alepha/redis";

import { LeaseProvider } from "./providers/LeaseProvider.ts";
import { LockProvider } from "./providers/LockProvider.ts";
import { MemoryLockProvider } from "./providers/MemoryLockProvider.ts";
import { RedisLockProvider } from "./providers/RedisLockProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./errors/LeaseLostError.ts";
export * from "./errors/LockAcquireError.ts";
export * from "./primitives/$lock.ts";
export * from "./providers/LeaseProvider.ts";
export * from "./providers/LockProvider.ts";
export * from "./providers/MemoryLockProvider.ts";
export * from "./providers/RedisLockProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

declare module "alepha" {
  interface Hooks {
    /**
     * Fires when a lock is successfully acquired.
     */
    "lock:acquired": {
      name: string;
      id: string;
      maxDurationMs: number;
    };
    /**
     * Fires when a lock is released: the handler completed or threw, or a
     * `lock:acquired` listener threw.
     */
    "lock:released": {
      name: string;
      id: string;
      heldMs: number;
    };
    /**
     * Fires when a lock acquisition contends with another holder.
     * Emitted whether the caller eventually acquires (`wait: true`) or fails.
     */
    "lock:contended": {
      name: string;
      id: string;
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Resource locking for distributed systems.
 *
 * **Features:**
 * - Distributed locks with timeout
 * - Time-based lock expiration
 * - Automatic release on scope exit
 * - Keyed leases (`LeaseProvider`), renewed while their function runs
 * - Distributed coordination via Redis
 * - Providers: Redis when `REDIS_URL` is set, Memory otherwise
 *
 * Set `REDIS_URL` and a lock held on one instance is held for all of them.
 * Leave it unset and locks only exclude callers inside this process. An app's
 * own `LockProvider` substitution wins over both.
 *
 * A `$job` cron tick runs on one instance either way: it is claimed in the
 * database, with no Redis.
 *
 * @module alepha.lock
 */
export const AlephaLock = $module({
  name: "alepha.lock",
  services: [LockProvider, LeaseProvider],
  variants: [MemoryLockProvider, RedisLockProvider],
  register: (alepha) => {
    const redis = alepha.inject(RedisActivation).isActive();
    alepha.with({
      optional: true,
      provide: LockProvider,
      use: redis ? RedisLockProvider : MemoryLockProvider,
    });
  },
});
