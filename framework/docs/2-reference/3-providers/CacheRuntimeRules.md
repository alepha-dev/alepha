# CacheRuntimeRules

## Import

```typescript
import { CacheRuntimeRules } from "alepha/cache";
```

## Overview

Judges `cache.low-hit-rate` across `$cache` containers (`alepha/cache/core`).

Works identically across VPS (Redis, Memory, Postgres) and Cloudflare
Workers (`workerd`), counting `cache:hit` and `cache:staleServed` as hits
and `cache:missed` as misses over a rolling window with a `minSamples`
floor so cold caches never emit startup noise.
