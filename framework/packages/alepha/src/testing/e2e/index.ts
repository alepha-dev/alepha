/**
 * Playwright's `test`, signed in as an account of `e2e.users` before it
 * starts. Everything of the test shares the session: `page`, `request`, and
 * any `browser.newContext()`.
 *
 * ```ts
 * import { expect, test } from "alepha/testing/e2e";
 *
 * test("lists my orders", async ({ page }) => {
 *   await page.goto("/orders");
 * });
 *
 * test.describe("signed out", () => {
 *   test.use({ user: null });
 * });
 * ```
 *
 * The realm needs `features: { testAccounts: true }`. An entry of its own
 * rather than part of `alepha/testing/playwright`: importing it loads
 * Playwright's runner.
 *
 * @module alepha.testing.e2e
 */
import {
  type APIRequestContext,
  type BrowserContextOptions,
  test as base,
} from "@playwright/test";
import { alephaServerAuthRoutes } from "alepha/server/auth";

export { expect } from "@playwright/test";

export interface TestAccountOptions {
  /**
   * Who the test is signed in as: the name of an account of `e2e.users`, the
   * first one by default. `null` starts it signed out.
   */
  user: string | null;
}

/**
 * Playwright's `test`, signed in as {@link TestAccountOptions.user}.
 */
export const test = base.extend<TestAccountOptions>({
  user: [null, { option: true }],

  // `provide` is Playwright's `use`, renamed so the React hooks lint does not
  // read it as React's.
  storageState: async (
    { user, playwright, baseURL, storageState },
    provide,
  ) => {
    if (user === null) {
      await provide(storageState);
      return;
    }
    // Given an empty state: the default is the one being made here.
    const request = await playwright.request.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
    });
    try {
      await provide(await signInAs(request, user, baseURL!));
    } finally {
      await request.dispose();
    }
  },
});

const signInAs = async (
  request: APIRequestContext,
  user: string,
  baseURL: string,
): Promise<BrowserContextOptions["storageState"]> => {
  const answer = await request.post(alephaServerAuthRoutes.testAccount, {
    data: { account: user },
    headers: { origin: new URL(baseURL).origin },
    maxRedirects: 0,
  });
  if (answer.status() !== 303) {
    throw new Error(
      answer.status() === 404
        ? `No test account "${user}". Declare it in e2e.users (alepha.config.ts), and set features: { testAccounts: true } on the realm.`
        : `Signing in as "${user}" answered ${answer.status()}: ${await answer.text()}`,
    );
  }
  return await request.storageState();
};
