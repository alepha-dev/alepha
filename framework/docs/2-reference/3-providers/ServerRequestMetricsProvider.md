# ServerRequestMetricsProvider

## Import

```typescript
import { ServerRequestMetricsProvider } from "alepha/server";
```

## Overview

Reports how many database queries each request ran, and how long they took.

It reads the `alepha.request.metrics` carrier the router seeds and the
layers that do the work fill (the ORM adds one `db` call per statement):

- a `Server-Timing` entry per resource, `db;dur=84;desc="12 queries"`, so a
  browser's devtools, a Playwright run or a load test sees how many round
  trips a response cost, in production too;
- a `warn` log when one request runs more database queries than
  `SERVER_DB_QUERY_WARN`: the shape of a query in a loop, which no single
  slow statement reveals.

Unlike `ServerTimingProvider` it is on in production, since that is
where the round trips cost the most. `options.header: false` keeps the log
and drops the header.

The header is written when the response is handed back, so the rest of a
streamed page is not in it; the warning waits for `server:response:end`,
and counts it.
