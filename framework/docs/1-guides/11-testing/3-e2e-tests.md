# End-to-End Tests

`alepha e2e` drives your application in a real browser with [Playwright](https://playwright.dev). There is nothing to install or configure: write a spec in `e2e/` and run the command.

```typescript check
// e2e/home.spec.ts
import { expect, test } from "@playwright/test";

test("the home page loads", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/My App/);
});
```

```bash
alepha e2e                    # every spec
alepha e2e checkout login     # the files whose path matches either name
alepha e2e --ui               # in Playwright's UI
```

`alepha verify` runs it too, after the build, once the app has a browser spec.

## What a run does

1. Builds the app, when `dist/` is older than the sources. Your tests never run against `alepha dev`.
2. Installs Playwright and the browser, the first time on a machine.
3. Starts the built server on a free port, which no other run or server uses.
4. Runs the specs, then stops the server.

A server that ends before the specs do stops the run there, instead of failing every test that is left. The command then finishes on its exit code or the signal that killed it, and the last lines it wrote. An app stopped by `SIGTERM` or `SIGINT` shuts down by itself and exits with code 0: its last lines name the signal (`Received signal`).

The server starts empty and knows nothing of your machine:

| Variable                                                         | Value in a run                                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                                                   | An in-memory SQLite database, migrated as the app starts. See [Postgres](#postgres)                    |
| `DATA_DIR`                                                       | An empty folder, where the mails and files of the run go                                               |
| `APP_SECRET`                                                     | A test value                                                                                           |
| `PUBLIC_URL`, `SERVER_PORT`                                      | The address of the run                                                                                 |
| `NODE_ENV`                                                       | `production`                                                                                           |
| `LOG_LEVEL`                                                      | `alepha.core:info,error`: errors, and the app's start and stop                                         |
| Every other variable your app declares with `$env`, or in `.env` | Unset, whatever your shell or `.env` says: a test can never reach your dev database or a real provider |

What the app needs beyond that goes in the `e2e` key of `alepha.config.ts`:

```typescript
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  e2e: {
    env: { ADMIN_EMAIL: "admin@example.com" },
  },
});
```

## Configuration

Every key is optional.

| Key          | Default              | Description                                                                                                                 |
| ------------ | -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `dir`        | `"e2e"`              | The folder of the specs                                                                                                     |
| `env`        | `{}`                 | Variables of the app, or a function of the run's addresses                                                                  |
| `devices`    | `["Desktop Chrome"]` | [Playwright devices](https://playwright.dev/docs/emulation#devices) every spec runs on                                      |
| `servers`    | `{}`                 | [Other servers](#other-servers) the app needs                                                                               |
| `users`      | `{}`                 | [Accounts](#signing-in) the tests sign in with                                                                              |
| `playwright` | `{}`                 | Any other [Playwright option](https://playwright.dev/docs/test-configuration), merged over the defaults. No function values |

By default, tests run one after the other because they share one server and its database. On CI (`CI` set), a failed test is retried twice and `test.only` fails the run. A failed test leaves its trace and screenshot in `node_modules/.alepha/e2e/results`.

```typescript
export default defineConfig({
  e2e: {
    devices: ["Desktop Chrome", "Pixel 7"],
    playwright: {
      timeout: 90_000,
      use: { locale: "fr-FR" },
    },
  },
});
```

## Command options

| Flag                          | Description                                                                |
| ----------------------------- | -------------------------------------------------------------------------- |
| `--grep`, `-g`                | Only the tests whose title matches                                         |
| `--project`, `-p`             | Only these devices, comma-separated: `--project "Pixel 7"`                 |
| `--shard`                     | One slice of the tests, `<index>/<count>`: one leg of a CI matrix          |
| `--dialect`                   | `sqlite` or `postgres`, for an app that keeps both                         |
| `--headed`, `--ui`, `--debug` | Show the browser, open Playwright's UI, or step through with its inspector |
| `--config`, `-c`              | A Playwright config to use instead. It starts its own servers              |

`PLAYWRIGHT_ARGS` passes anything else to Playwright, and `E2E_PORT` names the first port to try.

## Waiting for the page

A server-rendered page is visible before React has taken over, and a click or a keystroke in between is lost. Wait for it before the first interaction:

```typescript check
import { expect, test } from "@playwright/test";
import { waitForHydration } from "alepha/testing/playwright";

test("adds an item", async ({ page }) => {
  await page.goto("/items");
  await waitForHydration(page);
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
});
```

## Reading emails

Without a mail provider configured, an app writes its emails to `DATA_DIR`. `waitForEmail` reads them there:

```typescript check
import { expect, test } from "@playwright/test";
import { waitForEmail, waitForHydration } from "alepha/testing/playwright";

test("registers with a code", async ({ page }) => {
  await page.goto("/auth/register");
  await waitForHydration(page);
  await page.getByLabel("Email").fill("ada@example.com");
  await page.getByRole("button", { name: "Continue" }).click();

  const { code } = await waitForEmail("ada@example.com");
  await page.getByLabel("Code").fill(code!);
  await expect(page).toHaveURL("/");
});
```

It answers the newest email to that address, with its `subject`, `body`, `text`, `links` and verification `code`, and fails after 10 seconds (`timeout`). `subject`, `since` and `match` choose which email to wait for. `listEmails` takes the same filters and answers at once, to check that nothing was sent.

## Signing in

Turn [test accounts](/docs/guides-security-test-accounts) on in the realm, and name the ones your tests need:

```typescript
// src/api/Realm.ts
realm = $realm({ features: { testAccounts: true } });
```

```typescript
// alepha.config.ts
export default defineConfig({
  e2e: {
    users: {
      ada: { role: "admin" },
      bob: {},
    },
  },
});
```

Then import `test` from `alepha/testing/e2e`. Every test starts signed in as the first user, with no form to fill and no password:

```typescript check
// e2e/orders.spec.ts
import { expect, test } from "alepha/testing/e2e";

test("lists my orders", async ({ page }) => {
  await page.goto("/orders");
  await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
});

test.describe("as Bob", () => {
  test.use({ user: "bob" });

  test("has no admin page", async ({ page }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL("/");
  });
});

test.describe("signed out", () => {
  test.use({ user: null });

  test("asks to sign in", async ({ page }) => {
    await page.goto("/orders");
    await expect(page).toHaveURL(/auth\/login/);
  });
});
```

`page`, `request` and `browser.newContext()` share the session. A suite that is mostly signed out sets `playwright: { use: { user: null } }`.

A user takes a `name`, `email`, `role`, `realm` and `attributes`, as a [test account](/docs/guides-security-test-accounts) does. The app creates it at its first sign-in.

Files named `*.setup.ts` run before the others, for data every test needs.

## Other servers

`servers` starts what the app talks to, before the app. Each one gets a port of its own, which `env` reads:

```typescript
export default defineConfig({
  e2e: {
    servers: {
      // A command, told its port through `env`.
      idp: {
        command: "node e2e/mock-idp.ts",
        path: "/health",
        env: (e2e) => ({ PORT: `${e2e.port("idp")}` }),
      },
      // Another Alepha app, built and isolated the same way.
      directory: { app: "../directory" },
    },
    env: (e2e) => ({
      OIDC_ISSUER: e2e.url("idp"),
      DIRECTORY_URL: e2e.url("directory"),
    }),
  },
});
```

A server with neither (`partner: {}`) only keeps a port, for one a test starts itself. With `path`, the run waits for that page to answer; without it, for the port to accept connections. Specs read the addresses from `E2E_URL_IDP` and `E2E_URL_DIRECTORY`, and the app's own from `E2E_URL`. `E2E_DATA_DIR_DIRECTORY` is the `DATA_DIR` of that other app: `waitForEmail(to, { dataDir: process.env.E2E_DATA_DIR_DIRECTORY })` reads its emails.

## Postgres

An app with only Postgres migrations, or a run with `--dialect postgres`, uses the server `POSTGRES_TEST_URL` names, as [`alepha test`](/docs/cli-commands-toolchain) does. Each run creates a schema of its own and drops it at the end.

```bash
POSTGRES_TEST_URL=postgres://postgres:postgres@localhost:5432/postgres alepha e2e --dialect postgres
```

## In CI

`alepha verify` or `alepha e2e` is the whole job. Cache the browser to avoid downloading it on every run, on GitHub Actions for example:

```yaml
- uses: actions/cache@v6
  with:
    path: |
      ~/.cache/alepha/tools
      ~/.cache/ms-playwright
    key: alepha-e2e-${{ runner.os }}-${{ hashFiles('package-lock.json') }}
- run: npx alepha e2e
```

If the image lacks the browser's system libraries, run `npx playwright install-deps chromium` once in it.

## Accessibility

`expectPageAccessible(page)` from `alepha/testing/playwright` runs [axe](https://github.com/dequelabs/axe-core) on the page with the WCAG 2.0, 2.1 and 2.2 A and AA rules and fails with every violation: the rule id, its help URL, and the selector and HTML of each node. Same-origin iframes are scanned too. It needs `@axe-core/playwright`:

```bash
npm install -D @axe-core/playwright
```

```typescript
import { test } from "@playwright/test";
import { expectPageAccessible } from "alepha/testing/playwright";

test("the home page is accessible", async ({ page }) => {
  await page.goto("/");
  await expectPageAccessible(page, { exclude: ["#third-party-widget"] });
});
```

Options: `disable` (rule ids switched off for this call), `include` and `exclude` (CSS selectors). In a real browser the page is styled and laid out, so contrast and target size are measured here, unlike under jsdom.

`scanPageAccessibility(page, options?)` returns the same findings as data instead of failing, one item per rule and node (`rule`, `help`, `helpUrl`, `selector`, `html`), to compare against a checked-in list of known findings.

A pass is a floor: axe finds roughly half of real issues by its own figure, and it has no rule for non-text contrast (a field's border, a focus ring).

## Failing on what the page reports

`CspGuard` from `alepha/testing/playwright` fails a test when its page violates the app's Content-Security-Policy, naming the directive and what was blocked. Wrap Playwright's `test` once, in a fixtures file:

```typescript check
// e2e/fixtures.ts
import { test as base } from "@playwright/test";
import { CspGuard } from "alepha/testing/playwright";

export * from "@playwright/test";
export const test = CspGuard.extend(base);
```

Every spec then imports `test` from `./fixtures.ts` instead of `@playwright/test`, and a new inline script anywhere in the app fails the suite that reaches it.

`RuntimeViolationGuard.extend(test, { ignore })` wraps it the same way, and fails a test when a [browser runtime rule](/docs/guides-core-runtime-rules) fired on its page.

## Your own Playwright config

A suite that needs more (one server per worker, a Worker under wrangler) keeps a `playwright.config.ts`, beside `package.json` or in `e2e/`. `alepha e2e` then uses it as it is: it brings Playwright and Chromium, and the config starts its servers, which the run does not watch. Set `reuseExistingServer: false` there, or Playwright adopts whatever already listens on the port, a running `alepha dev` or an old build.

`createE2ePortAllocator` from `alepha/testing/playwright` hands each such suite a free port from a band of its own (4300-4999 by default), derived from a hash of the checkout path so two worktrees never pick the same one. The registry maps each suite to a slot, its offset inside a stride of 10; a second argument (`{ start, end, stride }`) moves the band.

```typescript check
// playwright.config.ts
import { defineConfig } from "@playwright/test";
import { createE2ePortAllocator } from "alepha/testing/playwright";

const e2ePort = createE2ePortAllocator({ web: 0, admin: 1 } as const);
const port = e2ePort("web");

export default defineConfig({
  testDir: "./e2e",
  use: { baseURL: `http://localhost:${port}` },
  webServer: {
    command: "node dist",
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    env: { APP_SECRET: "e2e-test-secret", SERVER_PORT: String(port) },
  },
});
```

| Situation               | Port returned                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `E2E_PORT` is set       | That port, for every suite. `worker()` adds the worker index to it.                                                                 |
| `E2E_PORT_<APP>` is set | That port. The first allocation writes it (`E2E_PORT_WEB` here), so a global setup calling `e2ePort("web")` agrees with the config. |
| Otherwise               | The first free candidate for this checkout. If the preferred one is busy, a line on stderr says which port was used instead.        |

`e2ePort.worker(app, workerIndex)` gives each Playwright worker its own port when every worker boots its own server (for example on its own in-memory database, so specs can run `fullyParallel`). `e2ePort.candidates(root, app)` and `e2ePort.root()` expose the list the allocator walks, for a test that wants to assert on it.
