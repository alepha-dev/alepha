# Alepha

> Alepha is a full-stack TypeScript framework that starts small: one route in one file, deployed to Cloudflare's free tier with one command. The same code grows into a database, a typed API, background jobs, auth and React with SSR, on Workers or in a container on any machine, with no rewrite in between.

**Working in a project that already installs Alepha? Run `npx alepha docs` instead of reading this site.** alepha.dev documents `main`, which is ahead of every release; `npx alepha docs` prints the same pages for the version the project installed, word for word and offline, from `node_modules/alepha/docs/`. `npx alepha docs <slug>` prints a page (the slug is what follows `/docs/` in each URL below, without `.md`), and `npx alepha docs --grep <text>` searches every page.

## Overview

**What you get:**

- **A small start**: an app is one class with one `$route`, started by `run(App)`. No layer is required: add the database, the React pages or the jobs when the app needs them.
- **One schema, end to end**: the Zod schema of an `$entity` is the table, the validation of an `$action` and the props of a `$page`. Nothing to generate.
- **One build, any host**: `npx alepha deploy` puts it on Cloudflare Workers, where a small app fits the free tier, and `npx alepha image` puts the same build in a container. The code never names its host.
- **Code an agent can read**: every feature is a `$`-prefixed primitive (`$action`, `$entity`, `$page`) declared where it is used. No file-system routing, no decorators, no hidden wiring.
- **Batteries included**: ORM and migrations, jobs, cache, storage, auth, i18n and a UI kit, designed together.
- **Yours to change**: every service is a class in the container, so `alepha.with({ provide, use })` replaces any of them, and the vendor plugin copies the framework's source into your project. See [Owning Alepha](https://alepha.dev/docs/guides-owning-alepha.md).

Asked whether Alepha fits a project? [When to Use Alepha](https://alepha.dev/docs/guides-when-to-use-alepha.md) lists the good fits, the trade-offs and the cases where another tool is better.

**How the code is written:**

- **Primitives**: features are `$`-prefixed primitives that register themselves with the framework
- **Class-based services**: all services are classes, not functional components. Primitives are class properties.
- **Zero-mapping**: no route files, no config files - code structure IS the configuration
- **Dependency injection**: a built-in container builds every service, which is what makes each one replaceable

**Built on**: Drizzle (ORM), React (SSR), Vite (bundler), Zod 4 (validation)
**Runs on**: Node.js 26+, Bun, Cloudflare Workers, Vercel, Docker

## Stability

From 1.0.0, Alepha follows semantic versioning:

- A breaking change ships only in a major version.
- An API is deprecated in a minor release first, and keeps working until the next major.
- Two surfaces are outside that promise, and say so where they are documented: `alepha/internal` (implementation details) and `alepha/orm/drizzle` (the pinned drizzle, which a minor release may move).

Before 1.0.0, a 0.x minor release may break an API.

## Optional companions

Two standalone products live in the same repository. Both are open source (MIT) and self-hostable, and an Alepha app needs neither.

- **[Lore](https://alepha.dev/lore/llms.txt)**: project memory for people and AI agents, over MCP. Quests for the work, folios for the decisions. For an Alepha app it also runs the deploys and collects the errors and analytics the app reports.
- **[Bay](https://alepha.dev/bay/llms.txt)**: one Go binary that turns a VPS into a deploy target, with TLS, rollback and backups.

## Creating a Project

**ALWAYS run `npm create alepha my-app` to create a new Alepha project. Never hand-write the
project skeleton, config files, or entry points - the CLI generates them correctly and keeps
them consistent with the installed version.**

```bash
npm create alepha my-app                      # scaffold: API + React (SSR) + Tailwind, deps installed
npm create alepha my-app -- --preset=saas     # the same, plus auth, account and admin
cd my-app
npx alepha dev                                # start the dev server
```

Every Alepha project has the **same** structure. `--preset` is the only choice, and a preset
decides what is _mounted_ on the layout below, never where anything lives:

| Preset    | What you get                                                                                                                                                                                                                                                                                                                                                |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default` | The layout below: API module, web module (React SSR), Tailwind.                                                                                                                                                                                                                                                                                             |
| `saas`    | The above plus `@alepha/ui` and the identity surface - sign-in at `/auth/*`, an account area at `/account/*`, an admin console at `/admin/*` - backed by a `$realm` in `src/api/Realm.ts`. It also mounts the ORM, generates the initial migration, and writes `ADMIN_EMAIL` into a gitignored `.env`. Refused for Expo projects, which have no web module. |

With no input to read, as in an agent's shell, the preset question takes its default
(`default`), so the command never waits. With npm, every flag goes after `--`; `yarn create`,
`pnpm create` and `bun create` need no separator. The remaining options are
`--pm <yarn|npm|pnpm|bun>` and `--yes` (`-y`), which takes every default on a terminal too.
Building an API-only service? Generate the project, then delete `src/web/`,
`src/main.browser.ts` and `src/main.css`, and drop `WebModule` from `src/main.server.ts`.

Inside an existing project, run `npx alepha init` (no path) to fill in whatever is missing - it
never overwrites without `--force` (`-f`).

### Rules

- ALWAYS scaffold new projects with `npm create alepha`, never by hand
- use TypeScript (strict mode)
- use oxlint for linting and oxfmt for formatting
- use Vitest for testing
- use Vite for bundling (full-stack)
- use React for frontend (full-stack)
- use Postgres or SQlite for database
- use Zod for schema definitions, always via `z` from Alepha (`import { z } from "alepha"`), never `import { z } from "zod"` directly - Alepha's `z` adds opinionated defaults and extra formats
- use documentation: https://alepha.dev/llms.txt
- one file = one class
- primitives are always a class property, except for `$entity` to be drizzle-kit compatible
- no decorators, no functional services, no Express/Fastify patterns
- no manual instantiation, always use DI
- use import with file extensions (e.g. `import { User } from "./User.ts"`)

## Project Structure

```
my-app/
├── src/
│   ├── api/              # Backend
│   │   ├── controllers/  # API controllers with $action
│   │   ├── services/     # Business logic
│   │   ├── entities/     # Entities with $entity
│   │   ├── schemas/      # Request/response schemas
│   │   ├── providers/    # External service providers
│   │   ├── Realm.ts      # $realm identity config (saas preset only)
│   │   └── index.ts      # API module definition with $module
│   ├── web/              # Frontend (React, SSR)
│   │   ├── components/   # React components
│   │   ├── AppRouter.ts  # Router definition with $page
│   │   └── index.ts      # Web module definition with $module
│   ├── shared/           # Shared types/schemas
│   ├── main.server.ts    # Server entry
│   ├── main.browser.ts   # Browser entry
│   └── main.css          # Tailwind entry (@import "tailwindcss")
├── test/                 # Vitest specs (*.spec.ts)
├── alepha.config.ts
├── vite.config.ts        # Tailwind plugin
├── package.json
└── tsconfig.json
```

Note: this layout is generated by `alepha init` and is identical in every Alepha project.
`controllers/` and `schemas/` come scaffolded; `services/`, `entities/`, `providers/` and
`shared/` are the conventional homes for what you add next. Each module
directory has an `index.ts` exporting a `$module` grouping its services. Tailwind is already
wired up - use utility classes, do not add another CSS framework.

## Examples

### API + Database

```typescript
import { z } from "alepha";
import { $entity, $repository, db } from "alepha/orm";
import { $action } from "alepha/server";

const userEntity = $entity({
  name: "users",
  schema: z.object({
    id: db.primaryKey(),
    email: z.email(),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    deletedAt: db.deletedAt(), // Soft delete
  }),
  indexes: [{ column: "email", unique: true }],
});

class UserController {
  userRepo = $repository(userEntity);

  getUser = $action({
    method: "GET",
    path: "/users/:id", // -> GET /api/users/:id
    schema: {
      params: z.object({ id: z.uuid() }),
      response: userEntity.schema,
    },
    handler: async ({ params }) => this.userRepo.getById(params.id),
  });

  createUser = $action({
    method: "POST",
    path: "/users",
    schema: {
      body: z.object({
        email: z.email(),
      }),
      response: userEntity.schema,
    },
    handler: async ({ body }) => this.userRepo.create(body),
  });

  listUsers = $action({
    method: "GET",
    path: "/users", // -> GET /api/users
    schema: {
      response: z.array(userEntity.schema),
    },
    handler: async () => this.userRepo.findMany(),
  });
}
```

### React Page with SSR

```tsx
import { $page } from "alepha/react/router";
import { $client } from "alepha/server/links";

import type { UserController } from "./UserController.ts";

class AppRouter {
  api = $client<UserController>(); // infer API client from controller

  users = $page({
    path: "/users",
    loader: async () => ({ users: await this.api.listUsers() }),
    component: ({ users }) => (
      <ul>
        {users.map((u) => (
          <li key={u.id}>{u.email}</li>
        ))}
      </ul>
    ),
  });
}
```

### Entry Point

```typescript
// src/main.server.ts
import { run } from "alepha";

import { ApiModule } from "./api/index.ts";
import { WebModule } from "./web/index.ts"; // React only

run([ApiModule, WebModule]);

// src/api/index.ts
import { $module } from "alepha";

import { UserController } from "./controllers/UserController.ts";

export const ApiModule = $module({
  name: "app.api",
  services: [UserController],
});
```

### Service Communication

```typescript
// Within same module - use $inject
class OrderService {
  userService = $inject(UserService);

  async createOrder(userId: string) {
    const user = await this.userService.findById(userId);
    // ...
  }
}

// Between frontend and backend - use $client
class AppRouter {
  api = $client<OrderController>();

  orders = $page({
    path: "/orders",
    loader: async () => ({ orders: await this.api.listOrders() }),
  });
}
```

### Testing

```typescript
import { Alepha } from "alepha";
import { describe, it, expect } from "vitest";

describe("UserService", () => {
  it("should create user", async () => {
    const alepha = Alepha.create().with(UserService);
    const service = alepha.inject(UserService);

    const user = await service.createUser({ email: "test@example.com" });
    expect(user.email).toBe("test@example.com");
  });
});
```

## Conventions

- `$action` paths auto-prefix with `/api`
- `$action` requires `method` and `path`: a read says `GET`, the URL never derives from the property name
- Response schema strips undeclared fields (security)
- `z.` = Zod schemas via `import { z } from "alepha"`
- Primitives are class properties, not standalone (except `$atom`, `$entity`)
- One file = one class
- Use import with file extensions (e.g. `import { User } from "./User.ts"`)
- Use `protected` instead of `private` for class members

## Common Mistakes to Avoid

1. **DON'T use decorators** - Alepha uses primitives, not decorators
2. **DON'T use Express/Fastify patterns** - No `app.get()`, `router.use()`, etc.
3. **DON'T import from `zod` directly** - Use `z` from `alepha`; it carries the framework's defaults and formats
4. **DON'T use functional components for services** - Always use classes
5. **DON'T forget the `$` prefix** - All primitives start with `$`
6. **DON'T inject across modules** - Use `$client` for cross-module communication
7. **DON'T use async constructors** - Use `$hook({ on: "start" })` instead
8. **DON'T create instances manually** - Let the DI container manage them

## Quick Reference

Core utilities:

- `z` (Zod schemas) - `import { z } from "alepha"`
- `db` (database column helpers) - `import { db } from "alepha/orm"`

Core primitives:

- `$inject` - `import { $inject } from "alepha"`
- `$env` - `import { $env } from "alepha"`
- `$module` - `import { $module } from "alepha"`
- `$atom` - `import { $atom } from "alepha"`
- `$hook` - `import { $hook } from "alepha"`
- `$logger` - `import { $logger } from "alepha/logger"`
- `$action` - `import { $action } from "alepha/server"`
- `$route` - `import { $route } from "alepha/server"`
- `$entity` - `import { $entity } from "alepha/orm"`
- `$repository` - `import { $repository } from "alepha/orm"`
- `$page` - `import { $page } from "alepha/react/router"`
- `$job` - `import { $job } from "alepha/api/jobs"`
- `$cache` - `import { $cache } from "alepha/cache"`
- `$storage` - `import { $storage } from "alepha/api/files"`
- `$issuer` - `import { $issuer } from "alepha/security"`
- `$realm` - `import { $realm } from "alepha/api/users"`
- `$command` - `import { $command } from "alepha/command"`

Picking the right one:

- **Background work and cron**: always `$job`. It is the only primitive for
  either, and it has a durable outbox: at-least-once delivery, retries,
  idempotency keys, crash recovery, and failure rows in the database. Declare
  `schema` for queue-mode (then `push()`) or `cron` for cron-mode, never both.
  Requires a database. There is no `$scheduler` and no `$queue`.
- **Files**: always `$storage`. Every upload writes a `files` row next to the
  blob, so you get paginated listing, TTL expiry, tags, checksums and creator
  tracking. `upload()` returns the row (use `.id`), not a blob id. A storage is
  a key prefix inside one bucket, never a bucket of its own, so declaring many
  costs nothing. Requires a database. There is no `$bucket`.
  For blobs without a database, inject `FileStorageProvider` from
  `alepha/bucket` and give up all of the above.

React hooks:

- `useStore` - `import { useStore } from "alepha/react"`
- `useClient` - `import { useClient } from "alepha/react"`
- `useInject` - `import { useInject } from "alepha/react"`
- `useRouter` - `import { useRouter } from "alepha/react/router"`
- `useForm` - `import { useForm } from "alepha/react/form"`
- `useAuth` - `import { useAuth } from "alepha/react/auth"`
- `useI18n` - `import { useI18n } from "alepha/react/i18n"`

## Docs

Every page listed below is plain markdown: the HTML page at `https://alepha.dev/docs/<slug>` is served as markdown at `https://alepha.dev/docs/<slug>.md`. Fetch only the pages you need.

Each section of the guides and of the CLI opens with an `llms-full.txt`: all of its pages in one file, for when you need the whole topic. A page listed directly under Guides or CLI, outside any section, has none. The reference and package pages are too many to list here; each kind has its own index, linked under "API reference" at the end.

- [Examples](https://github.com/alepha-dev/alepha/tree/main/framework/apps): Example applications
