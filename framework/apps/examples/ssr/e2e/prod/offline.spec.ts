import { expect, test } from "../fixtures.ts";

/*
 * `$serviceWorker` on the built app, under `wrangler dev`: `/sw.js` and the
 * shell come from the assets store with the generated `_headers`.
 *
 * `context.setOffline` is not documented to cover a worker's own fetches,
 * so every offline answer is checked to come from the service worker: a run
 * that reached the server would otherwise pass too.
 */
test.describe("offline", () => {
  test("a page opened once reopens offline; the others show the offline screen, never reloading", async ({
    page,
    context,
  }) => {
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);

    // In-app, through the router's anchor interception: /about's code loads
    // now, and the worker keeps it.
    await page.evaluate(() => {
      const a = document.createElement("a");
      a.href = "/about";
      a.id = "to-about";
      a.textContent = "About";
      document.body.appendChild(a);
    });
    await page.click("#to-about");
    await expect(
      page.getByRole("heading", { name: "About Page" }),
    ).toBeVisible();
    // The navigation's chunk is in the worker's cache before going offline.
    await page.waitForFunction(async () => {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        if (keys.some((it) => /\/chunk\.[^/]+\.js$/.test(it.url))) {
          return true;
        }
      }
      return false;
    });

    await context.setOffline(true);
    try {
      // /about: the shell from the worker, the page from its cached code.
      const about = await page.reload();
      expect(about?.fromServiceWorker()).toBe(true);
      await expect(
        page.getByRole("heading", { name: "About Page" }),
      ).toBeVisible();

      // An API call is never answered by the worker.
      const api = await page.evaluate(() =>
        fetch("/api/_links").then(
          () => "answered",
          () => "unreachable",
        ),
      );
      expect(api).toBe("unreachable");

      // /: its loader calls the API, so the offline screen, not an error.
      const home = await page.goto("/");
      expect(home?.fromServiceWorker()).toBe(true);
      await expect(page.locator("[data-alepha-offline]")).toBeVisible();

      // A page never opened: its code is nowhere, the offline screen again,
      // and no reload was attempted.
      const deferred = await page.goto("/deferred");
      expect(deferred?.fromServiceWorker()).toBe(true);
      await expect(page.locator("[data-alepha-offline]")).toBeVisible();
      expect(
        await page.evaluate(() =>
          sessionStorage.getItem("alepha:chunk-reload"),
        ),
      ).toBeNull();
    } finally {
      await context.setOffline(false);
    }
  });
});
