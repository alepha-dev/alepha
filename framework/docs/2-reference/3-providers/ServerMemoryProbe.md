# ServerMemoryProbe

## Import

```typescript
import { ServerMemoryProbe } from "alepha/server";
```

## Overview

The `process.heap-growth` runtime rule: detects sustained memory leaks on
long-lived Node and Bun processes without relying on GC performance
observers (which emit no entries on Bun) or forcing manual GC sweeps.

Samples `process.memoryUsage()` periodically via an unref'd timer and tracks
the minimum (trough) `heapUsed` within each sampling window. When the trough
rises strictly monotonically across `windows` consecutive windows and total
trough growth exceeds `limit` (in MB), reports a `process.heap-growth`
violation. Also checks an optional `rssLimitMb` ceiling on every sample.

Automatically off on serverless/workerd (`alepha.isServerless()`), in the
browser (`alepha.isBrowser()`), and under test (`alepha.isTest()`).
