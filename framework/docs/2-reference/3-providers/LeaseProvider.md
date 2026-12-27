# LeaseProvider

## Import

```typescript
import { LeaseProvider } from "alepha/lock";
```

## Overview

Runs a function while holding a key, over `LockProvider`.

`$lock` guards a whole handler, for a duration fixed in advance. A lease is
taken anywhere in a method, on any key, and is renewed for as long as the
function runs, so a short `ttl` frees the key soon after a crash without
cutting a long run.

```ts
class Imports {
  leases = $inject(LeaseProvider);

  async run(accountId: string) {
    await this.leases.run(`import:${accountId}`, async (lease) => {
      // one caller at a time per account; `lease.signal` aborts if the
      // key is lost while this runs
    });
  }
}
```

Callers of one container queue here, first come first served, and only the
first of them contends for the key: a caller waiting on its own process
never polls. Between instances there is no order.

A lease is not reentrant: taking a key inside a function that already holds
it waits for itself, until `wait` runs out.
