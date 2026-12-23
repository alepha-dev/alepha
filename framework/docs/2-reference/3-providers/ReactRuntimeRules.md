# ReactRuntimeRules

## Import

```typescript
import { ReactRuntimeRules } from "alepha/react/router";
```

## Overview

Browser-side React runtime rules (`alepha.react.rules.options`):

- `ui.repeated-action`: hooks `client:request:before` (before
  `BatchCollector.dedupe()`) to catch `$action` fetch N+1s and refetch storms.
- `ui.slow-interaction`: live INP via `WebVitalsCollector`, with safe
  non-PII target metadata (`tag` + `data-testid` or ARIA `role` only).
- `ui.layout-shift`: live CLS via `WebVitalsCollector`, the largest burst
  of shifts of one visit to a page.
- `ui.hydration-mismatch`: React SSR hydration mismatches from
  `react:render:recovered` using live router state.

All violations are attributed strictly to the active React route pattern
(`layer.route?.match`, fallback `"unknown"`) - never concrete URLs, query
strings, or user input text - and deduplicated in memory per page load.
