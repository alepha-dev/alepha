import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "./fixtures.ts";

/**
 * React/SSR mismatch reports. The production build says it by number: #418 is
 * the text mismatch, #423 the tree that had to be regenerated on the client.
 */
const isHydrationError = (text: string) =>
  text.includes("Hydration") ||
  text.includes("hydration") ||
  text.includes("did not match") ||
  text.includes("Minified React error #418") ||
  text.includes("Minified React error #423");

test.describe("Hydration", () => {
  /**
   * Opens `path` as a static host answers it: from the file the prerender
   * wrote. Returns the hydration errors the page logged.
   */
  const openPrerendered = async (page: Page, path: string, file: string) => {
    const prerendered = readFileSync(
      join(process.cwd(), "dist/public", file),
      "utf8",
    );
    await page.route(
      (url) => url.pathname === path,
      (route) => route.fulfill({ contentType: "text/html", body: prerendered }),
    );

    // An uncaught hydration error is a `pageerror`, a recovered one a log.
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    return errors.filter(isHydrationError);
  };

  /**
   * ui.alepha.dev is a static host: `/` is the file the prerender wrote, not
   * a render of the request. The prerender boots the app to `configure` and
   * never `start`, so a store value set on `start` is missing from that file
   * while the browser has it. The theme list was one: the file had no theme
   * picker, the browser rendered one, and every first load threw #418 (error
   * #586, quest #2341).
   *
   * ⚠️ The prerendered file is served explicitly. `yarn start` is a node
   * server that has run `start` and renders the URL itself, so a plain
   * navigation agrees with the browser and proves nothing.
   */
  test("the prerendered home hydrates without errors", async ({ page }) => {
    const errors = await openPrerendered(page, "/", "index.html");

    await expect(
      page.getByRole("button", { name: "Pick theme" }).first(),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  /**
   * The build renders every page in one container. The Members page seeds a
   * demo user while it renders, and the dashboard, rendered after it, was
   * written greeting that user, whom the browser does not have (#Q6355).
   */
  test("the prerendered dashboard greets nobody and hydrates without errors", async ({
    page,
  }) => {
    const errors = await openPrerendered(
      page,
      "/pages/admin/dashboard",
      "pages/admin/dashboard.html",
    );

    await expect(page.getByTestId("admin-dashboard-hello")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
