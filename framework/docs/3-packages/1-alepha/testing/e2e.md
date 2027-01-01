# Alepha - Testing E2e

## Installation

Part of the `alepha` package. Import from `alepha/testing/e2e`.

```bash
npm install alepha
```

## Overview

Playwright's `test`, signed in as an account of `e2e.users` before it
starts. Everything of the test shares the session: `page`, `request`, and
any `browser.newContext()`.

```ts
import { expect, test } from "alepha/testing/e2e";

test("lists my orders", async ({ page }) => {
  await page.goto("/orders");
});

test.describe("signed out", () => {
  test.use({ user: null });
});
```

The realm needs `features: { testAccounts: true }`. An entry of its own
rather than part of `alepha/testing/playwright`: importing it loads
Playwright's runner.
