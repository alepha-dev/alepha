# ServerRuntimeRules

## Import

```typescript
import { ServerRuntimeRules } from "alepha/server";
```

## Overview

The server's runtime rules (`alepha.server.rules.options`), judged once a
response is over (`server:response:end`):

- `request.slow-action`: the handler's duration, from the moment it was
  called (after the body was parsed), for every route but a page or an
  `$sse` stream. Its context says what the database took of it.
- `request.slow-page`: a page's time until its loaders resolved and the
  React shell was ready, which the page renderer records on the unit
  (`state.pageReadyMs`). Not the first byte: the early head leaves before
  the loaders run.
- `response.too-large`: the body's size before compression, a stream
  counted as it was read. File replies are not judged.

The timings are the router's (`state.handlerMs`), on `performance.now()`.
