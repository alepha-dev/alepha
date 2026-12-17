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

| Rule                    | Judges                                                                                                                                                                                                                                                                                                                 | Unit    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `request.slow-action`   | An `$action`'s (or a route's) duration, from its handler: after the body is parsed, so a slow upload is not a slow handler.                                                                                                                                                                                            | ms      |
| `request.slow-page`     | A `$page`'s time until its loaders resolved and the React shell is ready. The rest of a streamed page is not timed.                                                                                                                                                                                                    | ms      |
| `response.too-large`    | A response body's size before compression, a stream counted as it is read. File replies and static files are skipped.                                                                                                                                                                                                  | bytes   |
| `db.slow-query`         | One statement's duration, reported as `<op> <table>` with its call site, never its SQL. In a request or out of one.                                                                                                                                                                                                    | ms      |
| `db.too-many-queries`   | Statements one request runs, a streamed page's loaders included. Cache hits do not count.                                                                                                                                                                                                                              | queries |
| `db.repeated-query`     | Statements of one shape from one call site in one request, job run or websocket message: a query in a loop.                                                                                                                                                                                                            | queries |
| `db.unbounded-read`     | Rows one repository read returns; and, with `fullTable`, a read whose where names no column and has no limit (`findMany({})`), whatever it returns. A raw query is not judged.                                                                                                                                         | rows    |
| `sse.queries-per-event` | Statements an `$sse` stream runs between two emitted events (or before the first emit, or after the last emit when the stream closes). Cache hits do not count. Replaces `db.too-many-queries` on `$sse` endpoints.                                                                                                    | queries |
| `sse.repeated-query`    | Statements of one shape from one call site within one stream window (`windowMs`) of an `$sse` endpoint: catches a polling loop or an N+1 per emitted event. Replaces `db.repeated-query` on `$sse` endpoints.                                                                                                          | queries |
| `loop.blocked`          | Synchronous work that held the event loop (a large parse, a sort, a sync hash), measured by how late a timer fired. Named after the request in flight, or listing the requests in flight as suspects; never with a stack, since the blocking code has returned when it is seen. Node and Bun only, and off under test. | ms      |

An atomic batch (`DatabaseProvider.atomicBatch`) is one call: its statements
are reported at the line that called it, and count once toward
`db.repeated-query`, so a batch of twenty distinct writes is not a loop, while
a loop of batches is. Each statement still counts toward `db.too-many-queries`.

## What a violation looks like

Each violation fires the `runtime:rule:violated` event, on every occurrence:

```typescript
interface RuntimeViolation {
  rule: string; // "db.repeated-query"
  route?: string; // the route pattern, "/api/projects/:id", or the job's name
  method?: string; // "GET"
  measured: number; // what was measured
  limit: number; // the limit it crossed
  unit: string; // "ms", "bytes", "queries", "rows"
  coldStart: boolean; // judged against the cold-start limit
  stack?: string; // the call site, when one is known
  context: Record<string, string | number | boolean>; // identifiers only
}
```

The default reaction is a `warn` log, at most once per rule and route every
ten minutes. The event still fires every time, so a reporter can count them.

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

Each module keeps its rules in one atom: `alepha.server.rules.options` for the
server's, `alepha.orm.rules.options` for the database's. Every rule takes the
same settings:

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

`$page` and `$sse` take the same `rules` option, and so do `$job` and `$websocket`,
whose runs and messages are units of their own. An `$sse` stream skips
`request.slow-action` (its first emit may wait minutes) and uses
`sse.queries-per-event` and `sse.repeated-query` instead of the whole-request
database rules. A job that writes one row per item by design says so:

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

## The end of a response

Rules that judge a whole request run when its response is over, on the
`server:response:end` event: once a buffered body is handed back, once a
stream has been read to its end, or when the client goes away. A streamed page
is judged on everything its loaders did, not only on what ran before the first
byte. The event fires for every request, and is yours to listen to as well.
