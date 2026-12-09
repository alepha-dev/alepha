import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

/*
 * `$serviceWorker` in a real browser: an account signs in, opens a page
 * guarded by a sign-in, and the worker takes the page over. With the
 * network gone, a reload boots from the worker's shell and the page opens
 * again for the same user: the user was kept, never a token.
 */
const username = `off${randomUUID().slice(0, 8)}`;
const password = "Offline-e2e-123";

test("reopens a guarded page offline, its signed-in user kept", async ({
  page,
  context,
}) => {
  await page.goto("/auth/register");
  await page.getByRole("textbox", { name: "Username" }).fill(username);
  await page
    .getByRole("textbox", { name: "Password", exact: true })
    .fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  // The new account is offered a passkey before it leaves the page.
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page).not.toHaveURL(/\/auth\/register/);

  await page.goto("/auth/login");
  await page.getByRole("textbox", { name: "Username" }).fill(username);
  await page
    .getByRole("textbox", { name: "Password", exact: true })
    .fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/auth\/login/);

  await page.goto("/notes");
  await expect(page.getByTestId("notes-owner")).toHaveText(
    `Signed in as ${username}`,
  );

  // The worker installs after the load, then controls the page.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const kept = await page.evaluate(() =>
    localStorage.getItem("alepha-offline:/:user"),
  );
  expect(kept).toContain(username);
  expect(kept).not.toMatch(/token/i);

  await context.setOffline(true);
  const response = await page.reload();

  expect(response?.fromServiceWorker()).toBe(true);
  await expect(page.getByTestId("notes-owner")).toHaveText(
    `Signed in as ${username}`,
  );
  await expect(page.locator("[data-alepha-offline]")).toHaveCount(0);

  await context.setOffline(false);
});

test("serves /sw.js the browser never reads from its HTTP cache", async ({
  request,
}) => {
  const response = await request.get("/sw.js");

  expect(response.status()).toBe(200);
  const control = response.headers()["cache-control"] ?? "";
  const maxAge = /max-age=(\d+)/.exec(control)?.[1];
  expect(Number(maxAge ?? 0)).toBe(0);
  expect(await response.text()).not.toMatch(/\d{4}-\d{2}-\d{2}/);
});
