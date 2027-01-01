# Introduction

Alepha is a full-stack TypeScript application engine.

Most tools require assembling the stack: pick a router, configure an ORM, wire up auth,
set up queues, write deployment configs.

Alepha ships with all of it built-in.

## What is Alepha?

Alepha is an integrated, opinionated, full-stack engine for **Node.js 26+**, **Bun**, and
**Cloudflare Workers**. It automatically selects the right providers (HTTP server, SQL, Redis) based on
the runtime.

It is not a wrapper around Express or Fastify. It is not a React meta-framework like Next.js.
It is a complete full-stack platform: server, database, auth, queues, storage, and frontend - unified.

No layer is required, and the smallest app is one route in one file. Foundation alone is
enough for a CLI tool. Add Backend for an API, Frontend for a web app, Platform for users and
background jobs. Each layer builds on the previous.

| Layer          | Description                   | Primitives                                                |
| -------------- | ----------------------------- | --------------------------------------------------------- |
| **Foundation** | DI, lifecycle, config         | `$inject`, `$env`, `$module`, `$hook`, `$logger`          |
| **Backend**    | Database, storage, API        | `$entity`, `$action`, `$repository`, `$storage`, `$topic` |
| **Frontend**   | React with SSR, routing, i18n | `$page`, `$head`, `$atom`, `$dictionary`                  |
| **Platform**   | Users, auth, jobs, audits     | `$realm`, `$job`, `$audit`, `$notification`               |
| **Admin**      | Admin panel & auth UI         | `$pageAdmin`, `$settingsSection`, `$pageNav`              |

The same picture, from your code down to the runtime:

```mermaid
flowchart TD
  A["Your classes<br/>declare $ primitives"] --> C["Alepha container<br/>DI, lifecycle, env, modules"]
  C --> H["HTTP<br/>$route, $action"]
  C --> D["Data<br/>$entity, $repository, $storage"]
  C --> J["Async<br/>$job, $topic, $cache"]
  C --> R["React SSR<br/>$page"]
  H & D & J & R --> P["Providers chosen for the runtime"]
  P --> N["Node.js 26+"]
  P --> B["Bun"]
  P --> W["Cloudflare Workers"]
```

Your code only talks to primitives. Which HTTP server, database driver or queue
sits underneath is the provider the container binds for the runtime it starts on.

## Why Alepha in 2026?

The way software gets built has changed. AI assistants write large portions of application code.
Edge runtimes have matured. TypeScript is the lingua franca of web development.

Most frameworks were designed before these shifts. They rely on implicit conventions (file-system routing),
sprawling configuration, and glue code between dozens of third-party packages. This creates friction
for both humans and AI tools: the more implicit the rules, the harder it is to generate correct code.

Alepha was designed from scratch for this reality.

### Predictable patterns for AI-assisted development

Every feature in Alepha is expressed through **Primitives** - explicit `$`-prefixed factory functions
that declare intent directly in your code. There is no hidden magic, no runtime file-system scanning,
no decorator metadata.

An AI assistant reading this code knows exactly what it does:

```typescript
import { z } from "alepha";
import { $repository } from "alepha/orm";
import { $action } from "alepha/server";

import { orderEntity } from "./orderEntity.ts";

class OrderService {
  orders = $repository(orderEntity);

  create = $action({
    method: "POST",
    path: "/orders",
    schema: {
      body: z.object({ productId: z.uuid(), quantity: z.integer() }),
      response: orderEntity.schema,
    },
    handler: async ({ body }) => this.orders.create(body),
  });
}
```

The schema, the HTTP method, the validation, the return type - all visible in one place.
No jumping between files, no guessing which middleware runs first.

A machine-readable documentation file is available at [alepha.dev/llms.txt](https://alepha.dev/llms.txt). Inside a project, `npx alepha docs` prints the same pages for the installed version: see [Docs for Agents](/docs/guides-docs-for-agents).
AI assistants can consume it to understand the full API surface and generate correct Alepha code.

### Multi-runtime, zero configuration

Alepha detects the runtime at startup and swaps providers automatically. The same code runs on
Node.js, Bun, and Cloudflare Workers without conditional imports: the only runtime-specific step
is choosing the build target (`alepha build --runtime=...`, see below).

```typescript filename="src/main.ts"
import { run } from "alepha";
import { $route } from "alepha/server";

class App {
  root = $route({
    path: "/",
    handler: () => "Hello, Alepha!",
  });
}

run(App);
```

`run(App)` handles lifecycle management, signal trapping, and graceful shutdown. There is no
boilerplate to write and nothing to configure.

### One schema, everywhere

The biggest source of bugs in full-stack development is the boundary between layers.
You define a SQL schema, then a validation schema for the API, then a TypeScript interface
for the frontend. Change one, break the others.

Alepha uses **Zod** as the single source of truth, imported as `z` from `alepha` rather than
from `zod` directly - the framework's `z` carries its defaults and extra formats.

- `$entity` uses the schema to create the database table.
- `$action` uses the same schema to validate the HTTP request and a JSON response, and to describe
  the endpoint in OpenAPI once you add the [OpenAPI module](/docs/guides-server-openapi).
- `$page` uses the same schema to type your React component props.

Data flows from your database to your React component without ever losing its type information or
requiring a manual mapping layer.

## The Primitive Architecture

Alepha does not use decorators (like NestJS) or file-system magic (like Next.js). It uses
**Primitives** - factory functions starting with `$` that live directly in your class properties.

```typescript check
import { z } from "alepha";
import { $entity, $repository, db } from "alepha/orm";
import { $action } from "alepha/server";

const product = $entity({
  name: "products",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    price: z.number(),
    name: z.text(),
  }),
});

class ProductService {
  repo = $repository(product);

  create = $action({
    method: "POST",
    path: "/products",
    schema: {
      body: product.schema.pick({ name: true, price: true }),
      response: product.schema,
    },
    handler: async ({ body }) => {
      return await this.repo.create(body);
    },
  });
}
```

Each primitive registers itself with the dependency injection container at instantiation time.
The framework discovers your routes, entities, and jobs by reading the primitives on your classes -
not by scanning directories or parsing metadata.

## Infrastructure as Code

Common infrastructure needs are built-in primitives:

| Need              | Primitive  | What it does                                                         |
| ----------------- | ---------- | -------------------------------------------------------------------- |
| Background jobs   | `$job`     | Durable async work: retries, idempotency keys, crash recovery, steps |
| File uploads      | `$storage` | Files with metadata: querying, TTL, tags (S3, R2, disk)              |
| Cron jobs         | `$job`     | Same primitive, declared with `cron` instead of `schema`             |
| Pub/sub           | `$topic`   | Publish and subscribe to events                                      |
| Caching           | `$cache`   | Cache expensive computations                                         |
| Distributed locks | `$lock`    | Coordinate across processes                                          |
| Email             | `$email`   | Send transactional email                                             |
| Webhooks          | `$webhook` | Signed, retried outbound events with a delivery log                  |

Production builds compile to an optimized bundle deployable to Cloudflare, Bay, or any VPS.
Declarations like `$job({ cron })` automatically map to native platform formats (Cloudflare Triggers).

## Deployment Targets

`alepha build` produces a self-contained `dist/` folder. The build system supports multiple targets:

```bash
alepha build                       # Default: Node.js
alepha build --runtime=workerd     # Adapts to Cloudflare Workers
alepha build --runtime=static      # Static site generation
alepha build --runtime=bun         # Bun runtime
```

You can run the output directly:

```bash
alepha preview # On your machine, whatever the runtime
node dist    # Node.js
bun dist     # Bun
```

## Stability

From 1.0.0, Alepha follows semantic versioning:

- A breaking change ships only in a major version.
- An API is deprecated in a minor release first, and keeps working until the next major, so
  an upgrade inside a major is safe and the deprecations tell you what the next one removes.
- Two surfaces are outside that promise, and say so where they are documented:
  `alepha/internal`, which holds implementation details, and
  [`alepha/orm/drizzle`](/docs/guides-persistence-repository), whose pinned drizzle a minor
  release may move.

Before 1.0.0, a 0.x minor release may break an API.

## What Alepha is Not

- **Not a React meta-framework.** React is one optional layer. Alepha works fine as a pure API server.
- **Not a wrapper around Express/Fastify.** The HTTP server is built-in. There is no Express-style middleware chain to configure.
- **Not a micro-framework.** It ships with ORM, auth, queues, storage, scheduling, and more. You opt in to what you need.

[When to Use Alepha](/docs/guides-when-to-use-alepha) lists the good fits, the trade-offs and the
cases where another tool is the better choice.
