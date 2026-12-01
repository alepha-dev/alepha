import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

/**
 * Hydration patterns to treat as failures - React/SSR mismatch warnings.
 */
const isHydrationError = (text: string) =>
  text.includes("Hydration") ||
  text.includes("hydration") ||
  text.includes("did not match") ||
  text.includes("server rendered") ||
  // The production build says it by number: #418 is the text mismatch,
  // #423 the tree that had to be regenerated on the client.
  text.includes("Minified React error #418") ||
  text.includes("Minified React error #423");

test.describe("Hydration", () => {
  test("page hydrates without errors", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/docs/guides-introduction");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);

    // The app rendered (SSR + hydration produced a working page).
    // Note: we no longer assert the "Hydrated root element" log - it is an
    // `info` log that the production logger correctly suppresses, and the
    // docs e2e runs against the production build.
    await expect(page.locator("#root")).not.toBeEmpty();

    // No React hydration mismatch errors in the console.
    expect(consoleErrors.filter(isHydrationError)).toHaveLength(0);
  });

  /**
   * The production host serves the prerendered `/404` page for ANY unknown
   * path (`not_found_handling: "404-page"` in alepha.config.ts), so the
   * client hydrates HTML that was rendered at `/404` while the URL says
   * `/docs/<missing>`. Anything in the shell that derives from the URL then
   * differs between the two, and React #418 fires on every 404 (error
   * #521, quest #1675). The node server behind this suite renders the URL
   * it is given, so the mismatch is reproduced by fulfilling the navigation
   * with the built 404 page, the way the edge does.
   */
  test("a 404 served for a docs URL hydrates without errors", async ({
    page,
  }) => {
    const notFound = readFileSync(
      join(process.cwd(), "dist/public/404.html"),
      "utf8",
    );
    await page.route("**/docs/no-such-document", (route) =>
      route.fulfill({ status: 404, contentType: "text/html", body: notFound }),
    );

    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/docs/no-such-document");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);

    await expect(page.locator("#root")).not.toBeEmpty();
    // No tab for a document that does not exist: the strip is what differed.
    await expect(page.getByRole("tab")).toHaveCount(0);
    expect(consoleErrors.filter(isHydrationError)).toHaveLength(0);
  });

  /**
   * A `$primitive` reference page is linked, and listed in the sitemap, as
   * `%24`. The edge decodes that before its lookup, so it serves the file
   * written under the `$` name, and it used to find none: every visit got
   * the 404 shell and hydrated the real route over it, React #418 (error
   * #620, quest #2340). Like the tests around it, the file the edge would
   * serve is fulfilled here, since the node server renders the URL itself.
   */
  test("a $primitive reference page hydrates without errors", async ({
    page,
  }) => {
    const prerendered = readFileSync(
      join(
        process.cwd(),
        "dist/public/docs/reference-primitives-$sitemap.html",
      ),
      "utf8",
    );
    await page.route("**/docs/reference-primitives-%24sitemap", (route) =>
      route.fulfill({ contentType: "text/html", body: prerendered }),
    );

    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/docs/reference-primitives-%24sitemap");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);

    await expect(page.locator("#root")).not.toBeEmpty();
    await expect(page).toHaveTitle("$sitemap · Reference | Alepha");
    expect(consoleErrors.filter(isHydrationError)).toHaveLength(0);
  });

  test("home page hydrates without errors", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);

    await expect(page.locator("#root")).not.toBeEmpty();
    expect(consoleErrors.filter(isHydrationError)).toHaveLength(0);
  });

  /**
   * `/changelog` is prerendered like every other route, and Workers Static
   * Assets matches on the path alone: `/changelog?scope=ui` is answered with
   * the file built for `/changelog`, which is unfiltered. A client that read
   * the param during its first render would hydrate a filtered list onto
   * unfiltered HTML - #418 on every deep link into the changelog. The filter
   * is gated behind a `useSyncExternalStore` mount flag for exactly that.
   *
   * ⚠️ The prerendered file has to be served here explicitly, the same way
   * the 404 test above does it. `yarn start` is a node server that renders
   * whatever URL it is handed, query included, so it answers this request
   * with a filtered page and the two sides agree - the suite went green with
   * the gate deleted, which is the one result a hydration test must not give.
   */
  test("a deep link into the changelog filter hydrates without errors", async ({
    page,
  }) => {
    const prerendered = readFileSync(
      join(process.cwd(), "dist/public/changelog.html"),
      "utf8",
    );
    await page.route("**/changelog?scope=ui", (route) =>
      route.fulfill({ contentType: "text/html", body: prerendered }),
    );

    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/changelog?scope=ui");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);

    // The filter still arrives, so the gate delays it rather than losing it.
    await expect(page.getByRole("radio", { name: "UI" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(consoleErrors.filter(isHydrationError)).toHaveLength(0);
  });

  /**
   * A docs page says when its file was last committed, through `TimeAgo`,
   * which renders the exact date on the server and in the hydration pass. In
   * the browser's own zone that date was another day than the server's for
   * part of every day, and React #418 fired (error group 2350, #Q4671). The
   * server renders in UTC here and in CI: one of these two zones, a day
   * apart, sees another date than UTC whatever the hour of the commit.
   */
  for (const timezoneId of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    test.describe(`in ${timezoneId}`, () => {
      test.use({ timezoneId });

      test("a reference page with a last commit date hydrates without errors", async ({
        page,
      }) => {
        const consoleErrors: string[] = [];
        page.on("console", (msg) => {
          if (msg.type() === "error") consoleErrors.push(msg.text());
        });

        await page.goto("/docs/reference-react-hooks-usecspnonce");
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(500);

        await expect(page.getByText("Last commit:")).toBeVisible();
        expect(consoleErrors.filter(isHydrationError)).toHaveLength(0);
      });
    });
  }
});
