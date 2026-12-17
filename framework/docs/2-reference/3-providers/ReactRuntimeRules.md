# ReactRuntimeRules

## Import

```typescript
import { ReactRuntimeRules } from "alepha/react/router";
```

## Overview

Browser-side React runtime rules (`alepha.react.rules.options`).

Hooks `client:request:before` in the browser (before `BatchCollector.dedupe()`
collapses identical calls) to catch `$action` fetch N+1s and `useEffect`
refetch storms, grouped strictly by active React route pattern
(`layer.route?.match`) and action route template (`METHOD /api/path`) — never
concrete URLs, params, or query strings.
