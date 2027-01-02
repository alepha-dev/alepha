# Runtime rules

A linter for the running app. Static analysis cannot see a query run in a
loop, a statement that takes four seconds or a response of 30 MB, and tests run
on ten rows. The running app is where these show up, so Alepha watches it and
reports what breaks a rule.

This is not monitoring: there are no metrics, no baselines and no trends. A
rule is a fixed limit; crossing it is a **violation**, reported the way an
error is. Nothing is thrown, and the request goes on unchanged.

Every rule is on by default, in development, in production and under test.

## The rules

| Rule                    | Judges                                                                                                                                                                                                                                                                                                                                                | Unit     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `request.slow-action`   | An `$action`'s (or a route's) duration, from its handler: after the body is parsed, so a slow upload is not a slow handler.                                                                                                                                                                                                                           | ms       |
| `request.slow-page`     | A `$page`'s time until its loaders resolved and the React shell is ready. The rest of a streamed page is not timed.                                                                                                                                                                                                                                   | ms       |
| `response.too-large`    | A response body's size before compression, a stream counted as it is read. File replies and static files are skipped.                                                                                                                                                                                                                                 | bytes    |
| `http.repeated-call`    | Outbound `HttpClient` calls to the same origin and path template from one call site within a single unit: an outbound HTTP N+1 loop.                                                                                                                                                                                                                  | calls    |
| `http.slow-upstream`    | Duration of a single outbound `HttpClient` call: 3000 ms by default on every runtime, 5000 ms on a [cold start](#cold-start).                                                                                                                                                                                                                         | ms       |
| `cf.subrequest-budget`  | Share of the Workers subrequest `cap` one unit used on Cloudflare Workers (`alepha.isWorkerd()`), every outbound subrequest counted (HTTP, KV, R2, D1, Queues, AI, Email, Analytics Engine): catches runaway fan-out before it hits the ceiling. See [the cap](#the-subrequest-cap).                                                                  | %        |
| `db.slow-query`         | One statement's duration, reported as `<op> <table>` with its call site, never its SQL. In a request or out of one.                                                                                                                                                                                                                                   | ms       |
| `db.stalled`            | The longest wait of unrelated statements the database held up together: in flight at once, all over the limit of `db.slow-query`, and answered together or with an insert among them. One violation for all of them, and for the slow ones sent during it or within a second, instead of a `db.slow-query` each, naming the oldest and its call site. | ms       |
| `db.too-many-queries`   | Statements one request runs, a streamed page's loaders included. Cache hits do not count.                                                                                                                                                                                                                                                             | queries  |
| `db.repeated-query`     | Statements of one shape from one call site in one request, job run or websocket message: a query in a loop.                                                                                                                                                                                                                                           | queries  |
| `db.unbounded-read`     | Rows one repository read returns; and, with `fullTable` and during a request, a read whose where names no column and has no limit (`findMany({})`), whatever it returns, unless it is a `distinct` or `groupBy` read. A job is held to the row limit alone. A raw query is not judged.                                                                | rows     |
| `db.pool-wait`          | Time spent waiting to acquire a Postgres connection from the pool on Node and Bun servers (off on serverless/workerd and under test).                                                                                                                                                                                                                 | ms       |
| `sse.queries-per-event` | Statements an `$sse` stream runs between two emitted events (or before the first emit, or after the last emit when the stream closes). Cache hits do not count. Replaces `db.too-many-queries` on `$sse` endpoints.                                                                                                                                   | queries  |
| `sse.repeated-query`    | Statements of one shape from one call site within one stream window (`windowMs`) of an `$sse` endpoint: catches a polling loop or an N+1 per emitted event. Replaces `db.repeated-query` on `$sse` endpoints.                                                                                                                                         | queries  |
| `cache.low-hit-rate`    | A `$cache` instance whose hit ratio falls **below** its minimum after enough samples (`minSamples`), signalling a broken cache key or overly short TTL.                                                                                                                                                                                               | %        |
| `job.retry-storm`       | A `$job` execution retrying past its per-execution attempt threshold or bursting across retries within a rolling window.                                                                                                                                                                                                                              | attempts |
| `job.overrun`           | Share of its schedule interval one execution of a cron `$job` took, or a fire that overlaps a still-running one, on Node and Bun servers (off on serverless/workerd and under test). The default limit, 100, is the whole interval.                                                                                                                   | %        |
| `security.open-write`   | A mutating HTTP request (`POST`, `PUT`, `PATCH`, `DELETE`) that performs an ORM write outside an authorized context (`$secure`, `$basicAuth`, authenticated MCP transport, or `withAuthorizedContext()`).                                                                                                                                             | writes   |
| `loop.blocked`          | Synchronous work that held the event loop (a large parse, a sort, a sync hash), measured by how late a timer fired. Named after the request in flight, or listing the requests in flight as suspects; never with a stack, since the blocking code has returned when it is seen. Node and Bun only, and off under test.                                | ms       |
| `process.heap-growth`   | Monotonic heap-trough growth across consecutive sampling windows (or exceeding an optional `rssLimitMb` ceiling) on long-lived Node and Bun servers (off on serverless/workerd and under test).                                                                                                                                                       | MB       |
| `ui.repeated-action`    | Client-side `$action` calls to the same route template exceeding the rolling-window limit on the active React route (browser only).                                                                                                                                                                                                                   | calls    |
| `ui.slow-interaction`   | Browser Interaction to Next Paint (INP) duration exceeding the limit (default 500 ms) on the active React route, with PII-free target metadata (`tag`, `data-testid` or ARIA `role` only).                                                                                                                                                            | ms       |
| `ui.layout-shift`       | Browser Cumulative Layout Shift (CLS) score exceeding the limit (default 0.25) on the active React route: the largest burst of shifts of one visit to the page (less than 1 s apart, 5 s at most), not their sum since it was opened.                                                                                                                 | score    |
| `ui.hydration-mismatch` | React SSR hydration recovery errors on the active React route (default limit 0).                                                                                                                                                                                                                                                                      | count    |

An atomic batch (`DatabaseProvider.atomicBatch`) is one call: its statements
are reported at the line that called it, and count once toward
`db.repeated-query`, so a batch of twenty distinct writes is not a loop, while
a loop of batches is. Each statement still counts toward `db.too-many-queries`.

### A blocked loop: the app or the machine

A `loop.blocked` violation carries `context.cpuMs`, the CPU time the process
spent during the stall, all its threads included:

- **Close to the stall, or above it**: the process was working. A handler held
  the loop, or the garbage collector did.
- **Under a tenth of the stall**: the process was not running. The machine was
  busy or had stopped it, so the violation names no route and no suspect, and
  its `context.target` is `"process not running"`. A synchronous wait
  (`execSync`, a blocking read on a slow disk) uses no CPU either and reads the
  same way.
- **Between the two**: the process ran part of the time. The violation names its
  route as usual; compare `cpuMs` with `measured` before blaming it.

## What a violation looks like

Each violation fires the `runtime:rule:violated` event, on every occurrence:

```typescript
interface RuntimeViolation {
  rule: string; // "db.repeated-query"
  route?: string; // the route pattern, "/api/projects/:id", or the job's name
  method?: string; // "GET"
  measured: number; // what was measured
  limit: number; // the limit it crossed
  unit: string; // "ms", "bytes", "queries", "rows", "calls", "%", "MB", ...
  coldStart: boolean; // judged against the cold-start limit
  below?: boolean; // true for floor rules (such as cache.low-hit-rate)
  stack?: string; // the call site, when one is known
  context: Record<string, string | number | boolean>; // identifiers only
}
```

The default reaction is a `warn` log, at most once per rule, route and
`context.target` every ten minutes. The event still fires every time, so a reporter can count them.

```typescript
import { $hook } from "alepha";

class ViolationReporter {
  onViolation = $hook({
    on: "runtime:rule:violated",
    handler: (violation) => {
      // send it where your errors go
    },
  });
}
```

## Configuring a rule

Each module keeps its rules in one atom:

- `alepha.server.rules.options` (`serverRulesOptions`): HTTP request/response, outbound HTTP, Cloudflare subrequest budget, event-loop lag, and heap growth.
- `alepha.orm.rules.options` (`ormRulesOptions`): SQL queries, `$sse` streams, and Postgres pool wait.
- `alepha.cache.rules.options` (`cacheRulesOptions`): cache hit-rate floor.
- `alepha.jobs.rules.options` (`jobRulesOptions`): job retry storms and cron overruns.
- `alepha.security.rules.options` (`securityRulesOptions`): unauthenticated ORM writes (`security.open-write`).
- `alepha.react.rules.options` (`reactRulesOptions`): browser action storms, INP, CLS, and hydration mismatches.

Every rule takes the same base settings:

| Setting          | Meaning                                                      |
| ---------------- | ------------------------------------------------------------ |
| `enabled`        | Whether the rule judges anything.                            |
| `limit`          | The limit, in the rule's unit.                               |
| `coldStartLimit` | The limit for a cold start (below). Defaults to `limit`.     |
| `exclude`        | Route patterns never judged: `/api/reports`, `/api/admin/*`. |
| `excludeMethods` | HTTP methods never judged: `OPTIONS`.                        |

Set an atom like any other, before the app starts:

```typescript
alepha.store.mut(ormRulesOptions, (rules) => ({
  ...rules,
  "db.slow-query": { ...rules["db.slow-query"], limit: 500 },
}));
```

Routes declared `silent: true` (health checks, beacons) are judged by no rule.

### The subrequest cap

`cf.subrequest-budget` takes one more setting, `cap`: how many subrequests your
Cloudflare plan allows one request. Its `limit` is a percentage of that cap, not
a count: the defaults, `limit: 70` and `cap: 50`, report a unit that made more
than 35 subrequests. 50 is the free plan's cap. A paid plan allows far more
(10,000 by default, see [Cloudflare's limits](https://developers.cloudflare.com/workers/platform/limits/#subrequests)),
so an app on a paid plan sets it:

```typescript
import { serverRulesOptions } from "alepha/server";

alepha.store.mut(serverRulesOptions, (rules) => ({
  ...rules,
  "cf.subrequest-budget": { ...rules["cf.subrequest-budget"], cap: 10_000 },
}));
```

## Cold start

The first hit of a route on an instance pays for what later hits do not: lazy
imports, compilation, empty caches. So does every hit just after the app
became ready. These are judged against the wider `coldStartLimit`, and the
violation says `coldStart: true`. It works the same on Node, Bun and workerd.
Under `alepha dev`, cold starts are not judged at all: they pay for compiling
the modules they load, on demand.

## An exception on one primitive

When a route breaks a rule on purpose, say so where it is declared, with the
reason. The reason is required, as it is for a lint suppression: it is what
lets a reader remove the exception once its cause is gone.

```typescript
import { $action } from "alepha/server";

class ReportController {
  yearly = $action({
    method: "GET",
    path: "/reports/yearly",
    rules: {
      "request.slow-action": {
        limit: 5000,
        reason: "aggregates a year of orders; cached by the client",
      },
      "db.repeated-query": {
        enabled: false,
        reason: "one query per month, twelve at most",
      },
    },
    handler: async () => {
      // ...
    },
  });
}
```

`$page`, `$sse`, `$cache`, `$job`, and `$websocket` all accept the same `rules`
option, and individual client calls accept `rules: { "ui.repeated-action": { enabled: false, reason: "..." } }`
for deliberate polling or fan-out widgets. An `$sse` stream skips
`request.slow-action` (its first emit may wait minutes) and uses
`sse.queries-per-event` and `sse.repeated-query` instead of the whole-request
database rules. For custom authentication middleware (such as a bearer token
verified outside `$secure`), wrap the authorized handler with
`withAuthorizedContext(alepha, () => next(...args))` from `alepha/security` so
`security.open-write` recognizes the request as authorized. A job that writes
one row per item by design says so:

```typescript
import { $job } from "alepha/api/jobs";

class Reminders {
  send = $job({
    name: "reminders.send",
    description: "Sends the reminders that are due.",
    cron: "*/5 * * * *",
    rules: {
      "db.repeated-query": {
        limit: 200,
        reason: "one write per due reminder, 200 at most",
      },
    },
    handler: async () => {
      // ...
    },
  });
}
```

A browser batch (`POST /api/_batch`) runs each of its entries as a request of
its own: what an entry runs is judged against its action, with that action's
`rules`, and a violation names the action, never the batch route.

## Under test

Rules stay on in specs, timed on the real clock (`performance.now()`), so
`DateTimeProvider.travel()` never fakes a slow request. To assert a violation,
inject `RuntimeViolationRecorder` before the app starts:

```typescript
import { Alepha, RuntimeViolationRecorder } from "alepha";

const alepha = Alepha.create().with(App);
const violations = alepha.inject(RuntimeViolationRecorder);
await alepha.start();

// ... run the scenario ...

const violation = violations.expectOne("db.repeated-query");
violations.expectNone("db.slow-query");
```

Only the first hit of a route counts as a cold start in a spec. A spec that
judges one hit can turn cold starts off:
`alepha.inject(RuntimeRulesProvider).options.coldStart = false`.

For React component specs using `renderWithAlepha` from `alepha/testing/react`,
the return value exposes a `violations` recorder directly (backed by
`RuntimeViolationRecorder.listen(alepha)`):

```tsx
import { renderWithAlepha } from "alepha/testing/react";

const { violations } = await renderWithAlepha(<MyPage />);
// ... interact with the page ...
violations.expectNone();
```

For end-to-end tests in real Chromium, wrap your Playwright `test` fixture with
`RuntimeViolationGuard.extend(base)` from `alepha/testing/playwright` to fail
teardown on any browser runtime rule violation:

```typescript
import { test as base } from "@playwright/test";
import { RuntimeViolationGuard } from "alepha/testing/playwright";

export const test = RuntimeViolationGuard.extend(base);
```

## The end of a response

Rules that judge a whole request run when its response is over, on the
`server:response:end` event: once a buffered body is handed back, once a
stream has been read to its end, or when the client goes away. A streamed page
is judged on everything its loaders did, not only on what ran before the first
byte. The event fires for every request, and is yours to listen to as well.
