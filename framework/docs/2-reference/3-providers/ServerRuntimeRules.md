# ServerRuntimeRules

## Import

```typescript
import { ServerRuntimeRules } from "alepha/server";
```

## Overview

The server's runtime rules (`alepha.server.rules.options`), judged on
response end (`server:response:end`), outbound HTTP calls
(`client:transport:after`), and unit end (`RuntimeRulesProvider.onUnitEnd`):

- `request.slow-action`: the handler's duration, from the moment it was
  called (after the body was parsed), for every route but a page or an
  `$sse` stream. Its context says what the database took of it.
- `request.slow-page`: a page's time until its loaders resolved and the
  React shell was ready, which the page renderer records on the unit
  (`state.pageReadyMs`). Not the first byte: the early head leaves before
  the loaders run.
- `response.too-large`: the body's size before compression, a stream
  counted as it was read. File replies are not judged.
- `http.repeated-call`: outbound `HttpClient` N+1 calls to the same
  `<METHOD host/path-template>` from one call site within one runtime unit.
- `http.slow-upstream`: slow outbound `HttpClient` call timed with
  `performance.now()`, grouped by `<METHOD host>`.
- `cf.subrequest-budget`: Cloudflare Workers per-unit subrequest count
  (`HttpClient` + KV, R2, D1, Queue, AI, Email, WAE SQL reads) approaching
  the configured cap (workerd only, never under test).

The timings are on `performance.now()`.
