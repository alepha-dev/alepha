# OrmRuntimeRules

## Import

```typescript
import { OrmRuntimeRules } from "alepha/orm";
```

## Overview

The database's runtime rules (`alepha.orm.rules.options`):

- `db.slow-query`: one statement over the limit, in a unit or not;
- `db.stalled`: unrelated statements over that limit at once, which the
  database held up together: answered together, or with an insert among
  them, which has no rows to search for. One violation for all of them and
  for the slow ones that follow at once, and no `db.slow-query`;
- `db.too-many-queries`: one request's statements over the limit, judged
  once the response is over (a streamed page's loaders count);
- `db.repeated-query`: the same shape from the same call site more often
  than the limit in one unit (a request, a job run, a websocket message):
  a query in a loop;
- `db.unbounded-read`: a repository read returning more rows than the limit,
  or an unfiltered read with no limit;
- `db.pool-wait`: time spent waiting to acquire a Postgres connection from
  the pool on long-lived Node and Bun servers (off on serverless/workerd and
  under test);
- `sse.queries-per-event`: statements an `$sse` stream runs between two
  emitted events (or after the last emit on close), replacing
  `db.too-many-queries` on `$sse` endpoints;
- `sse.repeated-query`: the same shape from the same call site within one
  stream window (`windowMs`) of an `$sse` endpoint, replacing
  `db.repeated-query` on `$sse` endpoints.

A statement is described by its shape, `<op> <table>`, never its SQL.

The call site is captured as an `Error` when the repository is entered:
capturing is cheap, formatting the stack is not, so a stack is only
formatted for a statement a rule may report. Two statements share a call
site when their first frame outside the ORM is the same line and column,
which every pass of a loop shares. Measured on 100 statements per unit,
capturing costs nothing visible (Node: 4.10 ms without, 4.01 ms with; Bun:
1.98 ms and 2.06 ms), so every statement is captured, never a sample.
