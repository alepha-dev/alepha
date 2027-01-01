# Unit Tests

Specs are written for Vitest, and `alepha test` runs them with Vitest or, on [toolchain `bun`](#on-toolchain-bun), with `bun test`. Every new project works out of the box with a starter test file - Vitest comes with `alepha`, and `alepha test` provides its defaults without a separate Vite or Vitest config file.

Alepha's test defaults turn on Vitest's `globals: true`, and Alepha relies on it at runtime: that is how `Alepha.create()` finds `beforeAll` and `afterAll` (see [Lifecycle Management](#lifecycle-management)). The scaffolded `tsconfig.json` does not declare the global types, though, so specs import what they use, as the starter spec does:

```typescript
import { describe, expect, it } from "vitest";
```

To write specs without that line, add `"types": ["vitest/globals"]` to `compilerOptions` in your `tsconfig.json`. Both resolve through the link `alepha` puts in your `node_modules` (see [Where the tools live](/docs/cli-commands-toolchain#where-the-tools-live)). The examples below leave the import out for brevity.

## Setup

Every Alepha project is scaffolded with test support - no flag needed:

```bash
npm create alepha my-app
```

`alepha test` supplies the Vitest `test` defaults (`root` pinned to the project directory, `globals: true`) and merges any `test` or `vite.plugins` declared in `alepha.config.ts`; the scaffold writes a starter `test/dummy.spec.ts` and no separate Vitest or Vite config file. Specs live in `test/`, named `*.spec.ts`.

Run tests with `alepha test`. An optional positional argument filters the spec files by name:

```bash
alepha test                    # All tests
alepha test auth user          # Only specs whose path matches either name
alepha test test/user.spec.ts  # A single file
```

| Flag              | Effect                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--config`, `-c`  | Use an explicit Vitest config file instead of Alepha's defaults. Toolchain `node` only.                                                                                        |
| `--project`, `-p` | Run only these Vitest projects, comma-separated. Globs work: `-p web*` also picks up `web:jsdom` (see [React Tests](/docs/guides-testing-react-tests)). Toolchain `node` only. |
| `--shard <i>/<n>` | Run one slice of the spec files, e.g. `--shard 2/6` as one leg of a CI matrix. Files are split by count, not by duration.                                                      |
| `--coverage`      | Measure coverage and write the reports below.                                                                                                                                  |

See [`alepha test`](/docs/cli-commands-toolchain#test) in the CLI reference.

### Defaults

`alepha test` sets these before it reads `test` in `alepha.config.ts`, on both toolchains:

| Option               | Default                                                                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `globals`            | `true`                                                                                                                                         |
| `exclude`            | `node_modules`, and every folder whose name starts with a dot: the specs of a git worktree under `.claude/worktrees/` belong to another branch |
| `testTimeout`        | 20 seconds: the first test of a spec waits for a whole app to start, while every other spec does the same                                      |
| `server.deps.inline` | `@alepha/ui`, which imports stylesheets that Node.js cannot load                                                                               |
| `maxWorkers`         | In Lore CI (`LORE_CI=1`), 4 at most, since the machine runs other jobs. Elsewhere, what the test runner chooses                                |
| `retry`              | In Lore CI, 2: a real failure still fails three times. Elsewhere, 0                                                                            |

What the app sets replaces the default, except for the lists (`exclude`, `inline`), which add up. An entry of `test.projects` takes them with `extends: true`. A project that keeps its own `vitest.config.*` or `vite.config.*`, with no `test` in `alepha.config.ts`, has Vitest's defaults instead.

### Coverage

`--coverage` measures the run and leaves two machine-readable reports in
`coverage/`, which is already gitignored:

```bash
alepha test --coverage
```

|                                  |                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| `coverage/coverage-summary.json` | totals plus one entry per file, each with `lines`, `statements`, `functions` and `branches`. |
| `coverage/test-results.json`     | the run itself: how many tests passed, failed, were skipped, and per-file timings.           |

The browsable HTML report is still written beside them, and the normal test
output still prints. Both are easy to lose by hand: asking Vitest for the JSON
coverage reporter replaces the HTML one rather than adding to it, and asking for
the JSON test reporter replaces the default one, so a CI job that spelled this
itself would trade every readable failure for a file nobody reads on a green run.

The paths are fixed rather than configurable, because they are a convention that
other tools read. `lore quality push` finds both files without being told
where they are. A run that fails writes `test-results.json` only.

On toolchain `bun`, `--coverage` writes the same two files, and measures less:
`lines` and `functions`, with no `statements`, no `branches` and no HTML report.
When a server spec and a browser spec load the same file, its lines are added up
and its `functions` are a minimum: Bun gives a number for each pass, not which
functions ran.

`VITEST_ARGS` (`BUN_TEST_ARGS` on `bun`) is appended after everything above, so an explicit caller flag
still lands last on the command line.

## On toolchain `bun`

With [`toolchain: "bun"`](/docs/cli-commands-toolchain#two-toolchains) in `alepha.config.ts`, `alepha test` runs the same specs with `bun test`. They still import `vitest`, and nothing in them changes for most apps.

```bash
ALEPHA_TOOLCHAIN=bun alepha test    # try it without changing the config
```

The specs run in two passes, one after the other. Both always run, and a failure in either fails the command:

| Pass    | Files              | Environment                                                                                                   |
| ------- | ------------------ | ------------------------------------------------------------------------------------------------------------- |
| server  | everything else    | Bun                                                                                                           |
| browser | `*.browser.spec.*` | jsdom, the `browser` entries of packages, and polyfills (see [React Tests](/docs/guides-testing-react-tests)) |

### The runtime under test

**The specs run on Bun, with Alepha's Bun providers, whatever the app ships on.** An app built for Node.js or Workers tests its real runtime with [`alepha e2e`](/docs/guides-testing-e2e-tests), which runs the built app. `alepha test` ends with a reminder when the two differ.

### Options

`test` in `alepha.config.ts` is read on both toolchains. On `bun` it takes `globals`, `environment` (`node` or `jsdom`), `setupFiles`, `env`, `include`, `exclude`, `testTimeout`, `retry` and `maxWorkers` (as numbers), `clearMocks`, `mockReset`, `restoreMocks`, `unstubEnvs`, `unstubGlobals`, and `projects`, with one pass for each entry. Any other option stops the command before a spec runs, and the message names it.

`server.deps.inline` is accepted and does nothing: it is there for the packages Node.js cannot load as they are, such as one that imports a stylesheet, and Bun loads them.

Not read on `bun`: `vitest.config.*`, `vite.config.*`, `vite.plugins`, and the `[test]` section of a `bunfig.toml`. `alepha test` warns when it finds one.

### Differences

| In a spec                                                                   | On `bun`                                                                                                                               |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `expect.fail()`                                                             | Does not exist. Throw an error, or assert with `expect(...)`                                                                           |
| `NodeHttpServerProvider`                                                    | The server is `BunHttpServerProvider`. Name `ServerProvider`, which is right on both                                                   |
| `NodeSqliteProvider`                                                        | The database is `BunSqliteProvider`. Name `DatabaseProvider`, which is right on both, or `SqliteProvider` for the class of the runtime |
| A browser spec that imports a name missing from a package's `browser` entry | The file fails to load. With Vitest, the name is `undefined`                                                                           |
| A `$proxy` route that forwards a WebSocket                                  | Answers 501: on Bun, `$proxy` forwards HTTP only. The same holds for an app that ships on Bun                                          |
| Miniflare                                                                   | Its `fetch` calls need a small subclass: Bun's `fetch` ignores the dispatcher Miniflare gives it                                       |
| The `limits` of a SQLite database                                           | `bun:sqlite` has none. Set [`DATABASE_MAX_PARAMETERS`](#the-parameter-limit-of-d1), which works on both                                |

## Lifecycle Management

`Alepha.create()` wires itself to the test runner's hooks in test environments (this needs `globals: true`). You do not need `beforeAll`/`afterAll` for lifecycle:

- Created at module or `describe` scope, the container is started in `beforeAll` and stopped in `afterAll`.
- Created inside an `it`, it is stopped when that test finishes, but `beforeAll` has already run: call `await alepha.start()` yourself, as below.

```typescript
describe("Lifecycle", () => {
  it("should inject a service", async () => {
    const alepha = Alepha.create().with(MyService);
    const svc = alepha.inject(MyService);
    await alepha.start();

    const result = await svc.doSomething();
    expect(result).toBe("done");
  });
});
```

## Testing Actions

Actions expose two call modes: `.run()` for in-process invocation and `.fetch()` for HTTP simulation.

```typescript
import { Alepha, z } from "alepha";
import { $action } from "alepha/server";

class UserController {
  getUser = $action({
    method: "GET",
    path: "/users/:id",
    schema: { params: z.object({ id: z.uuid() }) },
    handler: async ({ params }) => ({ id: params.id, name: "Alice" }),
  });
}

describe("UserController", () => {
  it("should return user by id", async () => {
    const alepha = Alepha.create().with(UserController);
    const ctrl = alepha.inject(UserController);
    await alepha.start();

    const id = "0b3c3d6e-6f1a-4c3e-9d2b-8a7f5e4d3c2b";

    // Local call - no HTTP overhead
    const result = await ctrl.getUser.run({ params: { id } });
    expect(result.name).toBe("Alice");

    // HTTP simulation - goes through the full request pipeline
    const response = await ctrl.getUser.fetch({ params: { id } });
    expect(response.status).toBe(200);
    expect(response.data.name).toBe("Alice");
  });
});
```

## DI Substitution (No vi.mock)

Never use `vi.mock()` or `vi.spyOn()`. Alepha's dependency injection system replaces the need for traditional mocking. Use `.with({ provide, use })` to swap implementations.

```typescript
const alepha = Alepha.create().with({
  provide: PaymentService,
  use: FakePaymentService,
});

const svc = alepha.inject(PaymentService);
// svc is now an instance of FakePaymentService
```

## Memory Providers

Alepha ships memory implementations for all I/O-bound services. These run in-process with no external dependencies and include test assertion helpers.

| Provider                    | Import                     | Replaces                                                                                       |
| --------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------- |
| `MemoryFileSystemProvider`  | `alepha/system`            | File system                                                                                    |
| `MemoryShellProvider`       | `alepha/system`            | Shell commands                                                                                 |
| `MemoryQueueProvider`       | `alepha/queue`             | Job queues                                                                                     |
| `MemoryTopicProvider`       | `alepha/topic`             | Pub/sub topics                                                                                 |
| `MemoryLockProvider`        | `alepha/lock`              | Distributed locks                                                                              |
| `MemoryCacheProvider`       | `alepha/cache`             | Caching layer                                                                                  |
| `MemoryFileStorageProvider` | `alepha/bucket`            | File storage (S3, R2, etc.)                                                                    |
| `MemoryEmailProvider`       | `alepha/email`             | Email sending                                                                                  |
| `MemorySmsProvider`         | `alepha/sms`               | SMS sending                                                                                    |
| `MemoryCaptchaProvider`     | `alepha/captcha`           | Captcha verification                                                                           |
| `MemoryPaymentProvider`     | `alepha/api/payments`      | Payment service provider (see [Payments](/docs/guides-features-payments#local-development))    |
| `MemoryHttpClient`          | `alepha/server`            | Calls to external APIs made through `HttpClient` (see [External APIs](#example-external-apis)) |
| `MemoryAiProvider`          | `alepha/ai`                | AI model calls (see [Testing](/docs/guides-ai-assistant#testing))                              |
| `MemoryPushProvider`        | `alepha/api/notifications` | Push notifications                                                                             |
| `MemoryWebhookTransport`    | `alepha/api/webhooks`      | Outgoing webhooks                                                                              |

In test environments, `FileSystemProvider` and `ShellProvider` both default to
their memory implementations automatically (so do email, SMS, captcha, push
notifications and webhooks) - file writes and shell commands stay inside the
container unless a test opts back into the real thing:

```typescript
import { FileSystemProvider, NodeFileSystemProvider } from "alepha/system";

// Only when a test really needs the disk (e.g. real fixture files):
const alepha = Alepha.create().with({
  provide: FileSystemProvider,
  use: NodeFileSystemProvider,
});
```

### Example: File System

```typescript
import { MemoryFileSystemProvider } from "alepha/system";

const alepha = Alepha.create(); // memory file system is the test default

const fs = alepha.inject(MemoryFileSystemProvider);

// Run code that writes files...
await myService.generateReport();

// Assert with built-in helpers
expect(fs.wasWritten("/path/report.txt")).toBe(true);
expect(fs.wasWrittenMatching("/path/report.txt", /summary/)).toBe(true);
expect(fs.wasDeleted("/path/temp.txt")).toBe(true);
```

A call is recorded only once it succeeded, so a write that threw is not
reported as written. `wasWrittenMatching` reads the file's **final**
content: a path written twice matches on the second write, which is what
you want when a generator emits a placeholder before the real thing. Use
`wasEverWrittenMatching` for the rarer case where an intermediate write is
the subject.

Other helpers: `wasAppended(path)`, `wasWrittenWithMode(path, mode)` and
`getFileContent(path)`. To exercise an error path, set `writeFileError`,
`readFileError` or `mkdirError` to an `Error` and every matching call throws it
until `reset()`, which clears files, recorded calls and injected errors.

### Example: Shell Commands

```typescript
import { MemoryShellProvider } from "alepha/system";

const alepha = Alepha.create(); // memory shell is the test default

const shell = alepha.inject(MemoryShellProvider);

// Run code that executes shell commands...
await myService.installDependencies();

expect(shell.wasCalled("yarn install")).toBe(true);

// Structured results work too: a configured error becomes exitCode 1,
// mirroring ShellProvider.capture() on the real runtimes.
shell.errors.set("git diff --quiet", "dirty");
const result = await shell.capture("git diff --quiet");
expect(result.exitCode).toBe(1);
```

Canned output works the same way: `shell.outputs.set(command, output)`, or
`shell.configure({ outputs, errors, installedCommands })` to set several at
once. Every call lands in `shell.calls`; `wasCalledMatching(regex)` and
`getCallsMatching(regex)` match them by pattern.

### Example: External APIs

An app whose data comes from another team's API fakes that API with
`MemoryHttpClient`. It is not a default: substitute it for `HttpClient`.

```typescript
import { Alepha } from "alepha";
import { HttpClient, MemoryHttpClient } from "alepha/server";

const alepha = Alepha.create().with({
  provide: HttpClient,
  use: MemoryHttpClient,
});
const http = alepha.inject(MemoryHttpClient);

http.on("GET", "https://api.example.com/customers/:id", ({ params }) => ({
  id: params.id,
  name: "Ada",
}));
http.on("POST", "https://api.example.com/customers", () => ({ id: "c2" }), {
  status: 201,
});

// Run code that calls the API...

expect(http.calls("GET", "https://api.example.com/customers/:id")).toHaveLength(
  1,
);
expect(http.calls("POST", "https://api.example.com/customers")[0].body).toEqual(
  {
    name: "Grace",
  },
);
```

- **Matching.** A route is a method (`"*"` for any) and an absolute URL whose
  path may hold `:name` segments and a trailing `*`. The query string is not
  part of the match. The route registered last wins.
- **Answers.** A handler returns the data (sent as JSON, a string as text,
  `undefined` as a 204), or a `Response` for full control. `status` and
  `headers` options shape a data response. A handler that throws fails the
  call as a network error does.
- **Latency.** `delay: [5, "seconds"]` waits on `DateTimeProvider`'s clock, so
  `travel()` moves past it, and the call's own `timeout` fires against it.
- **Assertions.** Every answered or refused call lands in `http.recorded`
  with its method, URL, params, query, headers and body; `calls(method,
  pattern)` and `wasCalled(method, pattern)` filter them; `reset()` forgets
  routes and calls.
- **Unmatched calls fail.** A call to another origin with no route rejects,
  naming the method and the URL. A call to the app's own origin (a relative
  URL, the page's origin in the browser, the listening server on loopback, or
  one given to `passThrough(origin)`) reaches the real `fetch` unless a route
  matches it, so `$action.fetch()`, the link registry and `/api/_batch` keep
  working.

Only the transport is replaced: the timeout, cancellation, the cache, the
`client` span, the mapping of a 4xx or 5xx to an `HttpError` and the response
schema all run as they do against the network. The same instance answers unit
specs, `renderWithAlepha(element, { alepha })` and SSR loaders, since all of
them read the container's `HttpClient`.

**What is not intercepted.** Code that calls the global `fetch` directly
rather than `HttpClient`: `$proxy`, the OAuth providers, the email and AI
providers and `$serviceAccount` among the framework's own. `MemoryHttpClient`
never patches the global `fetch`.

## Test Data with Faker

`alepha/testing/faker` generates data from your Zod schemas, so fixtures follow the schema when it changes. It is built on Faker, which you install yourself:

```bash
npm install -D @faker-js/faker
```

Register `AlephaFake` and inject `FakeProvider`:

```typescript check
import { Alepha, z } from "alepha";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";

const userSchema = z.object({
  id: z.uuid(),
  firstName: z.text(),
  email: z.email(),
  age: z.integer().optional(),
});

const alepha = Alepha.create().with(AlephaFake);
const fake = alepha.inject(FakeProvider);

const user = fake.generate(userSchema);
const users = fake.generateMany(userSchema, 10);
```

Formats and constraints in the schema are respected, and property names refine plain strings: `firstName`, `email` or `city` get a matching value, not random text. Output is deterministic: each provider owns its own seeded Faker instance (seed `12345`), so a spec gets the same data on every run, and two containers never reset each other's sequence.

`configure()` tunes the generation and returns the provider:

| Option                 | Default              | Effect                                                     |
| ---------------------- | -------------------- | ---------------------------------------------------------- |
| `seed`                 | `12345`              | Reseeds the provider.                                      |
| `locale`               | `"en"`               | Faker locale.                                              |
| `optionalProbability`  | `0.3`                | Chance an optional field is left `undefined`.              |
| `nullableProbability`  | `0.2`                | Chance a nullable field is `null`.                         |
| `defaultArrayLength`   | `5`                  | Longest array when the schema sets no bound.               |
| `maxArrayLength`       | `20`                 | Cap on array length; `Infinity` respects `maxItems` alone. |
| `defaultRecordEntries` | `{ min: 2, max: 5 }` | Number of entries in a record.                             |

For one-off values, the module also exports Faker itself as `fake` (`fake.person.fullName()`). See [`alepha/testing/faker`](/docs/packages-alepha-testing-faker).

## Time Travel

Code that reads time through the injected `DateTimeProvider` (never `Date.now()`) is testable by moving the clock:

```typescript
const dateTime = alepha.inject(DateTimeProvider);
dateTime.pause(); // freeze the clock
await dateTime.travel([2, "hours"]); // jump forward
```

`travel()` also resolves `CronProvider` waits - **every `$job` cron in the container fires**, not just the one you are testing. Assert end state, not call counts, or a second cron firing will fail an otherwise-correct test.

## Database Testing

Without a `DATABASE_URL`, a test container uses an in-memory SQLite database, fresh for each container.

Alepha can also run tests against real Postgres: set `DATABASE_URL` to a `postgres://` URL for the whole run, or register `AlephaOrmTestPostgres` (from `alepha/orm`) in one spec to run it on the server `POSTGRES_TEST_URL` names. Under test, each container creates its own throwaway schema (`test_alepha_<epoch>_<random>`), runs the migrations into it, and drops it on stop; schemas older than an hour left by a crashed run are swept on the next start. `alepha test --dialect postgres` moves a whole SQLite suite onto the `POSTGRES_TEST_URL` server at once (see [Specs on Postgres](/docs/guides-persistence-sqlite-or-postgres#specs-on-postgres)).

Point `DATABASE_URL` at your test database via the `test.env` block of `alepha.config.ts`:

```typescript check
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  test: {
    env: {
      DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/postgres",
    },
  },
});
```

### Without transactions, as on D1

Cloudflare D1 has no transactions: `$transactional()` throws there, unless it declares `allowNonAtomic: true`, which runs the body in place; a failure halfway then keeps every write made before it. The SQLite drivers used by specs do roll back, and they run transactions one at a time, so a spec on them cannot see a race or a partial write that D1 would produce.

`DATABASE_TRANSACTIONS: false` switches transactions off for one container. `$transactional()` then runs its body in place (as D1 does with `allowNonAtomic: true`; without it, D1 refuses the block), `afterCommit` callbacks run at once and `Repository.transaction()` throws, as on D1. The switch is read only when `NODE_ENV` is `test`, so it can never reach production.

To reproduce a failure halfway, substitute the collaborator that fails rather than mocking it:

```typescript
import { Alepha, AlephaError } from "alepha";
import { AuditService } from "alepha/api/audits";

class ThrowingAuditService extends AuditService {
  public override async create(): Promise<never> {
    throw new AlephaError("audit insert failed");
  }
}

const alepha = Alepha.create({
  env: { DATABASE_URL: "sqlite://:memory:", DATABASE_TRANSACTIONS: false },
}).with({ provide: AuditService, use: ThrowingAuditService });

// The action's own write is kept, whatever the audit did.
```

### The parameter limit of D1

Cloudflare D1 refuses a statement that binds more than 100 values, where SQLite takes 32766: a hand-written `IN (...)` over a long list passes in a spec and fails in production. A repository helps: `createMany` splits its rows, and an `inArray` over more than 32 values binds one. Several shorter lists in one query still add up.

`DATABASE_MAX_PARAMETERS` gives the SQLite drivers a limit for one container, on Node.js and on Bun. A statement past it fails with `DbTooManyParametersError`, and `maxBoundParameters` on the database provider reports the same number, so `createMany` and `upsertMany` split their rows as they do on D1. Like `DATABASE_TRANSACTIONS`, it is read only when `NODE_ENV` is `test`. The lowest value is 20.

```typescript check
import { Alepha } from "alepha";
import { DatabaseProvider, DbTooManyParametersError, sql } from "alepha/orm";
import { expect, it } from "vitest";

it("refuses a list D1 would refuse", async () => {
  const alepha = Alepha.create({
    env: { DATABASE_URL: "sqlite://:memory:", DATABASE_MAX_PARAMETERS: 100 },
  });
  const database = alepha.inject(DatabaseProvider);
  await alepha.start();

  const ids = Array.from({ length: 101 }, (_, index) => sql`${index}`);

  await expect(
    database.execute(sql`SELECT 1 WHERE 1 IN (${sql.join(ids, sql`, `)})`),
  ).rejects.toThrow(DbTooManyParametersError);
});
```

To hold a whole suite to it, set it in the `test.env` block of `alepha.config.ts`.

## TestProvider Pattern

To unit test protected methods on a class, create a test subclass that exposes them:

```typescript
class TestCliProvider extends CliProvider {
  public testParseFlags = this.parseFlags.bind(this);
  public testResolveCommand = this.resolveCommand.bind(this);
}

const alepha = Alepha.create();
const cli = alepha.inject(TestCliProvider);
const result = cli.testParseFlags(["--verbose"], flagDefs);
```
