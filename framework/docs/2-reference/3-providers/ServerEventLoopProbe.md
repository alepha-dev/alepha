# ServerEventLoopProbe

## Import

```typescript
import { ServerEventLoopProbe } from "alepha/server";
```

## Overview

The `loop.blocked` runtime rule: a handler that runs synchronous work (a
large `JSON.parse`, a sort, a regex, a sync crypto call) freezes every
other request of the process while it runs.

Detected by a probe: an unref'd timer every `intervalMs`, whose lateness
is how long the loop was held. `monitorEventLoopDelay` measures the same
on Node and Bun, but as a histogram with no timestamp, which cannot say
which request was being served.

Attributed to the work in flight when the timer fired late: the router's
requests, the job runs and websocket messages (`RuntimeRulesProvider`), and
those that ended since the timer's last run, since the work that blocked
is often already done. A batch request counts as its local entries, each
a unit of its own with its action's route. With one,
the violation names its route; with several, it names none and lists them
as suspects. It carries no stack:
the blocking code has returned by the time the probe runs, and any stack
taken here would be the probe's own.

A violation carries `cpuMs`, the CPU time the process spent since the
timer was armed. Close to the stall, the process was working: a handler,
or garbage collection. Near zero, it was not running at all: the machine
had no CPU for it, or stopped it. No route is to blame then, so the
violation names none, lists no suspect, and carries a `target` of its own,
which keeps these stalls apart from the app's. A synchronous wait (a
blocking read, `execSync`) spends no CPU either and reads the same. Every
thread of the process counts, so the figure may exceed the stall: it tells
working from not running, and nothing finer.

Off on workerd, whose clock does not move during synchronous work (and
which enforces its own CPU limits), and under test, where timers are a
spec's to control.
