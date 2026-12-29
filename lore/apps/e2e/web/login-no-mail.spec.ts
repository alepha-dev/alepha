import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { waitForHydration } from "alepha/testing/playwright";

import { e2eWorkerPort } from "../../../../framework/scripts/playwright.port.ts";
import { expect, startLore, test } from "./_fixtures.ts";

/**
 * A Lore that cannot send mail signs in on one screen (#Q4854): the
 * address, the password and a passkey, with no code to ask
 * for and no "Forgot password?", since both end in a mail.
 */
test.describe("Sign-in without mail", () => {
  test("is one screen, with no code and no password reset", async ({
    browser,
  }, testInfo) => {
    const dataDir = mkdtempSync(
      join(tmpdir(), `lore-e2e-nomail-w${testInfo.workerIndex}-`),
    );
    const server = await startLore(
      e2eWorkerPort("lore-no-mail", testInfo.workerIndex),
      dataDir,
      { EMAIL_ENABLED: "false" },
    );
    const context = await browser.newContext({ baseURL: server.url });
    try {
      const page = await context.newPage();
      await page.goto("/auth/login", { waitUntil: "domcontentloaded" });
      await waitForHydration(page);

      await expect(
        page.getByRole("textbox", { name: /email/i }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: /password/i }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Sign in", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: /passkey/i }).first(),
      ).toBeVisible();

      await expect(
        page.getByRole("button", { name: /^continue$/i }),
      ).toHaveCount(0);
      await expect(page.getByText(/forgot password/i)).toHaveCount(0);
      await expect(page.getByText(/email me a code/i)).toHaveCount(0);
    } finally {
      await context.close();
      server.stop();
    }
  });
});
