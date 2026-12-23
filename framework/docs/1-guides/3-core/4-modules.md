# Modules

`$module` groups related services into named, self-contained units. It helps organize large applications into domain-driven bounded contexts.

## When to Use Modules

Do not use modules for small applications. They add structure that only pays off at scale.

A reasonable guideline: introduce modules when you have more than 30 actions in a single codebase. An application with 100 actions should have at least 3 modules.

It's also highly recommended in full-stack mode to make 2 modules: `api` (server) and `web` (client). The `api` module contains all server-side services and actions. The `web` module contains all client-side services (e.g. React components, hooks, etc). This keeps server and client code separate and prevents accidental imports of server-only code into the client.

## Basic Usage

```typescript check
import { $module } from "alepha";

class PaymentService {
  /* ... */
}
class InvoiceService {
  /* ... */
}

const billingModule = $module({
  name: "billing",
  services: [PaymentService, InvoiceService],
});
```

Register the module with the container:

```typescript
const alepha = Alepha.create().with(billingModule);
```

All services listed in `services` are registered in the container when the module is loaded. In dev and tests, each one is also created at that moment. A production build creates a pure class, such as a controller, on its first use instead: see [Swapping Implementations](/docs/guides-core-alepha-instance#swapping-implementations) for what that asks of the class.

## Module Names

Module names must follow the pattern `project.module.submodule` - lowercase letters, hyphens, and dots:

```txt
core                    // valid
my.app                  // valid
my.app.billing          // valid
my-app.billing          // valid
```

The regex: `/^[a-z-]+(\.[a-z-][a-z0-9-]*)*$/`

Module names are used in logging. Each service in a module has its logger prefixed with the module name:

```txt
[23:45:53.326] INFO <billing.PaymentService>: Processing payment
```

This enables per-module log level configuration:

```bash
LOG_LEVEL=billing:debug,info
```

## Module Options

```typescript
interface ModulePrimitiveOptions {
  name: string; // required
  services?: Array<Service>; // services to register
  imports?: Array<Service<Module>>; // other modules this one depends on
  variants?: Array<Service>; // opt-in services (not auto-registered)
  primitives?: Array<PrimitiveFactoryLike>; // primitive factories to associate
  atoms?: Array<Atom<any>>; // atoms to register in state
  register?: (alepha: Alepha) => void; // extra registration logic
}
```

## Registration Order

All services in the `services` array are registered automatically:

```typescript
const mod = $module({
  name: "my.module",
  services: [A, B, C], // all three are registered
});
```

A `register` function adds custom logic - conditional providers, atom seeding, environment checks - but it never suppresses auto-registration: `services` are always registered. The ordering guarantee is: `atoms` are registered, then `register()` runs, then `imports` are wired, then `services` are registered - so substitutions recorded in `register()` (e.g. `alepha.with({ provide, use })`) apply to the services registered after it.

```mermaid
flowchart LR
  W["alepha.with(MyModule)"] --> A[register atoms]
  A --> R["run register(alepha)"]
  R --> I[wire imports]
  I --> S[register services]
  S --> L[container locks after the start hooks]
```

```typescript
const mod = $module({
  name: "my.module",
  services: [A, B, C],
  register: (alepha) => {
    if (process.env.FEATURE_X) {
      alepha.with({ provide: A, use: SpecialA });
    }
  },
});
```

Services listed in `variants` are _not_ auto-registered - they're opt-in implementations the user wires explicitly with `alepha.with(...)` (e.g. a transport choice), or that exist only once something injects them. They still belong to the module (its name in logs, its `LOG_LEVEL` prefix). `alepha/crypto` declares `SecretProvider` this way, so an app that signs nothing never has to set `APP_SECRET`.

## Module Dependencies

Declare dependencies on other modules with `imports` - preferred over nesting modules in `services`:

```typescript
const ServerModule = $module({
  name: "server",
  imports: [CoreModule, DatabaseModule],
  services: [ServerProvider],
});
```

Modules can also contain other modules in their `services` array:

```typescript
class RandomService {
  very = $inject(VeryRandomService);
}

const CoreModule = $module({
  name: "core",
  services: [RandomService, VeryRandomService],
});

class DatabaseService {
  /* ... */
}

const DatabaseModule = $module({
  name: "database",
  services: [DatabaseService],
});

class ServerProvider {
  /* ... */
}

const ServerModule = $module({
  name: "server",
  services: [CoreModule, DatabaseModule, ServerProvider], // this is valid
});

const alepha = Alepha.create().with(ServerModule);
```

Each service retains its own module context. `RandomService` belongs to `"core"`, `DatabaseService` belongs to `"database"`, and `ServerProvider` belongs to `"server"`.

## Auto-Discovery

If a service belongs to a module (set by `$module`), injecting that service anywhere will automatically load its parent module:

```typescript
const billingModule = $module({
  name: "billing",
  services: [PaymentService],
});

// In another service, just inject PaymentService directly.
// The billing module is loaded automatically.
class OrderService {
  payments = $inject(PaymentService);
}
```

There is no need to explicitly register `billingModule` if something already depends on one of its services.

## Registering Atoms

Modules can register atoms in their state:

```typescript
import { $atom, $module, z } from "alepha";

const billingConfig = $atom({
  name: "billing.config",
  schema: z.object({
    currency: z.text({ default: "USD" }),
    taxRate: z.number().default(0.2),
  }),
  default: { currency: "USD", taxRate: 0.2 },
});

const billingModule = $module({
  name: "billing",
  services: [PaymentService],
  atoms: [billingConfig],
});
```

## Dependency Graph

Inspect the dependency graph to see module associations:

```typescript
const alepha = Alepha.create().with(ServerModule);
console.log(alepha.graph());
// {
//   RandomService: { from: ["core"], module: "core" },
//   DatabaseService: { from: ["database"], module: "database" },
//   ServerProvider: { from: ["server"], module: "server" },
//   ...
// }
```
