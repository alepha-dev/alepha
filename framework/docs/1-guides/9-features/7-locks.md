# Locks

`$lock` is a middleware that lets one caller at a time run a handler. It takes a
lock before the handler and releases it after, whether the handler returned or
threw. Over Redis the lock holds across every instance of the app.

```typescript check
import { $lock } from "alepha/lock";
```

## Guarding a handler

Put it in the `use` array of an `$action`, a `$job`, a `$page` or a `$pipeline`:

```typescript check
import { $lock } from "alepha/lock";
import { $action } from "alepha/server";

class Payouts {
  run = $action({
    method: "POST",
    path: "/payouts/run",
    use: [$lock({ name: "payouts" })],
    handler: async () => {
      // only one caller runs this at a time
    },
  });
}
```

`name` can also be a function of the handler's arguments, to lock one resource
rather than the whole handler. `name` is required: a middleware has no property
key to fall back on.

```typescript check
import { $pipeline } from "alepha";
import { $lock } from "alepha/lock";

class Accounts {
  recompute = $pipeline({
    use: [$lock({ name: (id: string) => `account:${id}` })],
    handler: async (id: string) => {
      console.log("recomputing", id);
    },
  });
}
```

## Options

| Option        | Default          | What it does                                                        |
| ------------- | ---------------- | ------------------------------------------------------------------- |
| `name`        |                  | The lock's key: a string, or a function of the handler's arguments. |
| `wait`        | `false`          | Wait for the lock instead of failing at once.                       |
| `maxDuration` | `[5, "minutes"]` | How long the lock can be held before it expires by itself.          |

## When the lock is taken

Without `wait`, a call that finds the lock held throws `LockAcquireError`.

With `wait: true`, it tries again every 500 milliseconds for up to `maxDuration`,
then throws the same error.

`LockAcquireError` carries no HTTP status, so in an `$action` it answers a 500. The
handler cannot catch it, since the middleware throws before the handler runs, and
an action's [`errors`](/docs/guides-server-typed-errors) cover the handler alone. If
a held lock is a normal outcome for that caller, put a
[middleware](/docs/guides-core-pipelines) of your own before `$lock` in `use`: the
first one is the outermost, so it can catch the error.

## How long a lock lasts

⚠️ **`maxDuration` is not a timeout on your handler.** The lock expires, the
handler keeps running, and the next caller gets in. Set it above the longest run
you expect.

The lock then protects what comes after: on release, a holder deletes the lock
only if it still owns it, so a handler that outlived `maxDuration` cannot release
the next holder's lock.

An expired lock is also what frees a key after a crash: an instance that dies
holding one blocks others for at most `maxDuration`.

## A lease in the middle of a method

`$lock` guards a whole handler. To hold a key around a few lines, or a key you only
know once the handler runs, inject `LeaseProvider`:

```typescript check
import { $inject } from "alepha";
import { LeaseProvider } from "alepha/lock";

class Imports {
  leases = $inject(LeaseProvider);

  async run(accountId: string) {
    await this.leases.run(
      `import:${accountId}`,
      async (lease) => {
        for (const page of [1, 2, 3]) {
          lease.signal.throwIfAborted();
          console.log("importing", accountId, page);
        }
      },
      { wait: [10, "seconds"] },
    );
  }
}
```

| Option       | Default           | What it does                                                                   |
| ------------ | ----------------- | ------------------------------------------------------------------------------ |
| `wait`       | `[30, "seconds"]` | How long to wait for a held key before `LockAcquireError`. `0` tries once.     |
| `ttl`        | `[30, "seconds"]` | How long the key outlives its last renewal, so how long a crash blocks others. |
| `renewEvery` | a third of `ttl`  | How often the key is renewed.                                                  |
| `signal`     |                   | Stops waiting for the key when it aborts.                                      |

The key is renewed for as long as the function runs, then released, whether the
function returned or threw. Callers in one process enter in the order they came;
between instances there is no order.

A lease can still be lost: the process froze past `ttl`, or Redis went away.
`lease.signal` then aborts with a `LeaseLostError`. The function is not interrupted,
so check the signal before a step that must not run twice.

`acquire()` returns the lease itself, for a hold that does not end with a function.
Call `lease.release()` when you are done.

⚠️ **A lease is not reentrant.** A function that takes a key it already holds waits for
itself, then fails.

### `$lock` or a lease

|                         | `$lock`                                    | `LeaseProvider`                             |
| ----------------------- | ------------------------------------------ | ------------------------------------------- |
| What it guards          | A whole handler, declared in `use`.        | Any lines, on a key computed on the spot.   |
| A run longer than usual | The lock expires at `maxDuration`.         | The key is renewed until the function ends. |
| A run that never ends   | Others get in after `maxDuration`.         | Others stay out while the process lives.    |
| A held key              | Fails at once, or waits with `wait: true`. | Waits up to `wait`.                         |

Take `$lock` by default. Take a lease when the key or the moment is not the handler's,
or when you cannot say how long the work lasts.

## Providers

| Provider             | Selected                | Reach           |
| -------------------- | ----------------------- | --------------- |
| `MemoryLockProvider` | by default              | This process.   |
| `RedisLockProvider`  | when `REDIS_URL` is set | Every instance. |

⚠️ **Without `REDIS_URL`, a lock only excludes callers in the same process.** Two
instances both enter, and nothing warns you.

On Cloudflare Workers a lock is memory only, per isolate, and the first call logs
a warning that says so. Use an [`$actor`](/docs/guides-persistence-actors) to
exclude callers across isolates.

A substitution of your own for `LockProvider` wins over both defaults.

## Cron jobs

A `$job` with a `cron` claims each tick in the database, so a tick runs once
across the replicas that share it, with no Redis. A claim that fails for another
reason than a replica having taken it lets the tick run anyway.

The job also takes a lock while it runs, which keeps a manual `trigger()` from
overlapping a scheduled run. That lock is per process without `REDIS_URL`, and
across every instance with it. With `retry`, it covers only the tick writing its
row: the handler runs afterwards, outside the lock, so a `trigger()` can overlap
it.

Both come with the `lock` option, `true` by default. It has no effect on queue or
direct jobs, which rely on claiming a row instead. See
[Background jobs](/docs/guides-features-background-jobs).

## Hooks

These fire for `$lock` only, not for a lease.

| Hook             | Fires when                                                     | Payload                       |
| ---------------- | -------------------------------------------------------------- | ----------------------------- |
| `lock:acquired`  | A caller takes the lock.                                       | `name`, `id`, `maxDurationMs` |
| `lock:released`  | The lock is let go, after the handler or a failed listener.    | `name`, `id`, `heldMs`        |
| `lock:contended` | A caller found it held, whether or not it gets the lock later. | `name`, `id`                  |

A `lock:acquired` listener that throws fails the call: the handler does not run,
and the lock is released, with `lock:released` fired as for any other failure.
