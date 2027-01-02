# Internal Events

Alepha uses a hook-based event system for lifecycle management and cross-service communication.

## Confusion Warning

- `$hook` is not a React Hook (e.g. `useState`). It is an event listener.
- `$hook` is not a pub/sub system. Use `$topic` for pub/sub.

## Lifecycle

When `alepha.start()` is called, the framework emits `configure`, `start` and `ready`, in that order; `alepha.stop()` emits `stop`. Each one waits for every hook of the previous one to finish. [The Alepha Instance](/docs/guides-core-alepha-instance#lifecycle) draws the whole sequence, failure path included.

| Hook        | When                                           | Typical use                               |
| ----------- | ---------------------------------------------- | ----------------------------------------- |
| `configure` | Before start, once every service is registered | Register providers, resolve configuration |
| `start`     | After configure                                | Connect to databases, start listeners     |
| `ready`     | After start                                    | Application is fully operational          |
| `stop`      | On shutdown (SIGINT/SIGTERM or manual)         | Close connections, flush buffers          |

All four receive the `Alepha` instance as payload.

A new service is refused once the `start` hooks have run, so a `configure` or a `start` hook can still register one.

Hooks of one event run one after the other, each awaited before the next, never in parallel. A hook that throws during `configure`, `start` or `ready` aborts the boot. During `stop`, every hook runs even when one throws, and `stop()` reports the failures together once all of them have run.

## Using $hook

Register hooks with the `$hook` primitive. It must be a class property, on a singleton service: a `$hook` instantiated after the app has started (a scoped or transient service built during a request) throws, since a hook is never unregistered and would leak once per instantiation.

```typescript
import { $hook } from "alepha";
import { $logger } from "alepha/logger";

class DatabaseService {
  log = $logger();

  onStart = $hook({
    on: "start",
    handler: async () => {
      await this.connectToDatabase();
      this.log.info("Database connected");
    },
  });

  onStop = $hook({
    on: "stop",
    handler: async () => {
      await this.disconnectFromDatabase();
      this.log.info("Database disconnected");
    },
  });
}
```

### Hook options

```typescript
$hook({
  on: "start", // required: event name
  handler: async () => {
    /* ... */
  }, // required: callback
  priority: "first", // optional: "first" | "last" (default: insertion order)
});
```

`priority: "first"` places the hook at the front of the execution queue. `priority: "last"` places it at the end. Without a priority, hooks execute in registration order (which follows dependency order). For finer ordering relative to specific services, `before` and `after` accept a service class or instance (or an array of them) whose hooks this one must run before or after:

```typescript
class CacheWarmer {
  onStart = $hook({
    on: "start",
    after: DatabaseService, // the database is connected first
    handler: async () => {
      /* ... */
    },
  });
}
```

`priority` sorts first; `before` and `after` then order hooks within the same priority tier.

### Hook call tracking

Each `$hook` instance tracks how many times it has been called:

```typescript
const alepha = Alepha.create().with(App);
await alepha.start();

const app = alepha.inject(App);
console.log(app.onStart.called); // 1
```

> This is useful for testing to ensure hooks are called the expected number of times.

## Built-in Hooks

The core `Hooks` interface defines:

```typescript
interface Hooks {
  configure: Alepha; // configuration phase
  start: Alepha; // start phase
  ready: Alepha; // ready phase
  stop: Alepha; // shutdown phase
  "state:mutated": {
    // state change notification
    key: keyof State;
    value: any;
    prevValue: any;
  };
  "state:registered": { atom: Atom }; // an atom was registered
}
```

Other modules extend this interface. For example, `alepha/logger` adds `log:entry`, `alepha/server` adds server-related hooks, and so on.

## Custom Hooks

Define custom hooks using TypeScript module augmentation:

```typescript
declare module "alepha" {
  interface Hooks {
    "billing:invoice:created": {
      invoiceId: string;
      amount: number;
    };
  }
}
```

### Listening to custom hooks

As a class property with `$hook`:

```typescript
class NotificationService {
  onInvoice = $hook({
    on: "billing:invoice:created",
    handler: async ({ invoiceId, amount }) => {
      await this.sendReceipt(invoiceId, amount);
    },
  });
}
```

Or directly on the event manager:

```typescript
alepha.events.on("billing:invoice:created", ({ invoiceId, amount }) => {
  console.log(`Invoice ${invoiceId} created for ${amount}`);
});
```

`alepha.events.on()` returns an unsubscribe function:

```typescript
const unsubscribe = alepha.events.on("billing:invoice:created", handler);
// later...
unsubscribe();
```

### Emitting custom hooks

```typescript
await alepha.events.emit("billing:invoice:created", {
  invoiceId: "inv_123",
  amount: 99.99,
});
```

The `emit` method accepts options:

```typescript
await alepha.events.emit("billing:invoice:created", payload, {
  log: true, // log execution timing of each hook
  catch: true, // catch errors and log them instead of throwing
});
```

With `log: true`, a `report` object (`{ completed: [], failed: [] }`) you pass in the options is filled with the callers of the hooks that finished and, under `catch: true`, of those that threw (without `catch`, the first throw ends the emit). `alepha.events.callers(event)` lists who listens to an event, which is what to print when a hook is missing.

## Compiled Events (advanced)

`emit()` already compiles and caches an optimized executor per event, so there is no overhead
to avoid in normal code. `compile()` exists to hoist that one cache lookup out of a hot loop:

```typescript
// After all hooks are registered (e.g. after start)
const onRequest = alepha.events.compile("server:request:before", {
  catch: true,
});

// In the request handler - returns void if sync, Promise if async
const result = onRequest({ request, route });
if (result) await result;
```

## Naming hooks

Hook names follow `namespace[:subject]:verb[:phase]`, with lower camel case
inside each segment. Interceptable operations end in `before` and their later
observers in `after`. Observed operations use `begin`, `success`, `error` and
`end`. Facts use a past participle without a phase, for example
`payments:captured` or `cache:hit`. No `onX` or `beforeX` segment is allowed.
The only bare names are `configure`, `start`, `ready` and `stop`; log entries use
`log:entry`. The explicitly preserved job lifecycle/control family remains
`job:begin`, `job:success`, `job:error`, `job:end` and `job:cancel`.

Nothing checks that a name your application declares follows this convention:
that is up to you. Only the retired names below are refused, when they are used.

The complete migration table is at the end of this page. New application facts can be
named `myApp:task:completed`; an interceptable operation can use
`myApp:task:run:before`. Register listeners before startup. A retired name is an
error even when TypeScript has been bypassed, so stale listeners fail at boot.

## Retired hook names

Every retired name and the name that replaced it. A retired name throws at `$hook`, `events.on` and `events.emit`.

| Old hook                    | Replacement                        |
| --------------------------- | ---------------------------------- |
| `server:onRequest`          | `server:request:before`            |
| `server:onSend`             | `server:response:before`           |
| `server:onResponse`         | `server:response:after`            |
| `server:onError`            | `server:request:error`             |
| `client:beforeFetch`        | `client:fetch:before`              |
| `client:onRequest`          | `client:request:before`            |
| `client:onError`            | `client:request:error`             |
| `action:onRequest`          | `action:request:before`            |
| `action:onResponse`         | `action:response:after`            |
| `files:beforeUpload`        | `files:upload:before`              |
| `email:sending`             | `email:send:before`                |
| `sms:sending`               | `sms:send:before`                  |
| `log`                       | `log:entry`                        |
| `cache:miss`                | `cache:missed`                     |
| `cache:revalidate`          | `cache:revalidated`                |
| `cache:stale`               | `cache:staleServed`                |
| `capacitor:app:state`       | `capacitor:app:stateChanged`       |
| `capacitor:auth:signout`    | `capacitor:auth:signedOut`         |
| `cloudflare:queue`          | `cloudflare:queue:received`        |
| `commerce:capture:stray`    | `commerce:capture:strayDetected`   |
| `commerce:checkout:email`   | `commerce:checkout:emailCaptured`  |
| `commerce:checkout:paying`  | `commerce:checkout:paymentStarted` |
| `form:change`               | `form:changed`                     |
| `mcp:tool:end`              | `mcp:tool:call:end`                |
| `node:request`              | `node:request:before`              |
| `notification:delivery`     | `notification:delivery:reported`   |
| `rate-limit:consume:denied` | `rateLimit:consume:denied`         |
| `react:browser:render`      | `react:browser:render:before`      |
| `react:recoverable:error`   | `react:render:recovered`           |
| `react:server:edge`         | `react:edge:configure:before`      |
| `react:server:shell`        | `react:shell:render:before`        |
| `serverless:cron`           | `serverless:cron:triggered`        |
| `state:mutate`              | `state:mutated`                    |
| `state:register`            | `state:registered`                 |
| `web:request`               | `web:request:before`               |
| `websocket:connect`         | `websocket:connected`              |
| `websocket:disconnect`      | `websocket:disconnected`           |
| `websocket:error`           | `websocket:error:reported`         |
| `websocket:message`         | `websocket:message:received`       |
