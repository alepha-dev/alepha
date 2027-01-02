# RuntimeRulesProvider

## Import

```typescript
import { RuntimeRulesProvider } from "alepha";
```

## Overview

The machinery every runtime rule plugs into: a linter for the running app.

A rule is a fixed limit (a statement's duration, the statements of one
request, a response's size). Crossing it is a violation, reported as a
`runtime:rule:violated` event with what was measured, the limit, and a
stack when a call site is known. Nothing is thrown and the request goes on
unchanged: this reports what breaks a rule, the way an error is reported,
and is not monitoring (no metrics, no baselines).

- **Units.** A request, a job run or a websocket message is a
  `RuntimeUnit`, seeded in the async context by its owner, so a rule
  judged several calls below (a query) knows which route it served, its
  overrides, and whether it is a cold start.
- **Cold start.** The first hit of a route on this instance, and any hit
  within `coldStartWindowMs` of `ready`, are judged against the wider
  `coldStartLimit`: a first request pays for lazy imports, JIT and empty
  caches.
- **Default reaction.** One `warn` log per rule, route and target every
  `dedupWindowMs`, timed with `performance.now()`, as every rule is: a
  spec's `DateTimeProvider.travel()` never fakes a violation.
