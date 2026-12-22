import { readFileSync } from "node:fs";

import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import { extractCode, findLatestEmail, waitForHydration } from "./_helpers.ts";

// No wipe of the dev-mail directory here: spec files run in parallel
// workers, and deleting every `.eml.json` used to race another file's
// registration between "submit" and "find the verification mail". Every
// lookup filters on its own unique address, so nothing needs clearing.

/**
 * The email, Continue, then the code read off disk: the register page of an
 * instance that sends mail is the email-first flow (#E199), and the code
 * makes the account.
 */
const sendAndEnterCode = async (page: Page, email: string) => {
  const field = page.getByRole("textbox", { name: "Email", exact: true });
  const otp = page.locator("input[data-input-otp]");
  const sentAfter = Date.now();
  // Each action times out on its own: the code may be sent while the next try
  // waits for a button that is gone (#Q5998).
  await waitForHydration(page);
  await expect(async () => {
    if (!(await otp.isVisible())) {
      await field.fill(email, { timeout: 2_000 });
      await expect(field).toHaveValue(email, { timeout: 2_000 });
      await page
        .getByRole("button", { name: /^continue$/i })
        .click({ timeout: 2_000 });
    }
    await expect(otp).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });

  const emailPath = await findLatestEmail(email, 15_000, sentAfter);
  expect(emailPath).not.toBeNull();
  const code = extractCode(readFileSync(emailPath!, "utf-8"));
  expect(code).toHaveLength(6);
  await otp.fill(code!);
};

/**
 * The screen after the code on Lore, which asks no names: the passkey offer,
 * when the browser can make one.
 */
const declinePasskey = async (page: Page) => {
  const later = page.getByRole("button", { name: /^not now$/i });
  if (
    await later.waitFor({ timeout: 15_000 }).then(
      () => true,
      () => false,
    )
  ) {
    await later.click();
  }
};

test.describe("Register", () => {
  test("asks the email alone under Create your account, with the captcha out of sight", async ({
    page,
  }) => {
    await page.goto("/auth/register");
    // `networkidle` never settles once Turnstile is loaded: its widget polls.
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByText("Create your account")).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Email", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Password", exact: true }),
    ).toHaveCount(0);
    // The test site key (`1x...AA`) passes without a challenge, so the
    // widget is mounted and takes no room.
    await expect(page.getByTestId("captcha")).toHaveAttribute(
      "data-shown",
      "false",
    );
  });

  test("registers by code and lands signed in on home", async ({ page }) => {
    test.setTimeout(60_000);
    const email = `usr${Date.now()}@example.com`;

    await page.goto("/auth/register");
    await page.waitForLoadState("domcontentloaded");
    await sendAndEnterCode(page, email);
    await declinePasskey(page);

    await page.waitForURL(/^http:\/\/[^/]+\/$/, { timeout: 15_000 });
  });

  test("?intent=createProject shows banner and lands on /new-project after signup", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const email = `intent${Date.now()}@example.com`;

    await page.goto("/auth/register?intent=createProject");
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByText(/create an account to continue/i)).toBeVisible({
      timeout: 5_000,
    });

    await sendAndEnterCode(page, email);
    await declinePasskey(page);

    // Post-register redirect via ?r= → / ?action=createProject → Home pushes to projectCreate.
    await page.waitForURL(/\/new-project(\?|$)/, { timeout: 15_000 });
  });
});
