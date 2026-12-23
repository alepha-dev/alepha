import { expect, test } from "./_fixtures.ts";

const NOINDEX = /<meta(?=[^>]*name="robots")(?=[^>]*content="noindex")[^>]*>/;

/**
 * `robots.txt` and the manifest are code now, and a file in `public/` would
 * answer ahead of the route, so this drives the built server rather than the
 * primitives: the route is what a crawler reaches.
 *
 * The other host is `$robots.spec.ts`'s: this server has no `PUBLIC_URL`, as a
 * self-hosted image has none.
 */
test.describe("robots.txt, noindex and the manifest", () => {
  test("robots.txt lets a crawler read every page, so it sees the noindex", async ({
    request,
  }) => {
    const response = await request.get("/robots.txt");

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/plain");
    const body = await response.text();
    expect(body).toContain("Allow: /");
    expect(body).not.toContain("Disallow");
  });

  // The HTML the server sends, never the hydrated page: that is what a
  // crawler reads first.
  test("the home page may be indexed", async ({ request }) => {
    const response = await request.get("/");

    expect(response.status()).toBe(200);
    expect(await response.text()).not.toMatch(NOINDEX);
  });

  for (const path of [
    "/auth/login",
    "/auth/register",
    "/terms",
    "/acme",
    "/acme/quests/12",
    "/acme/request",
    "/acme/no/such/page",
  ]) {
    test(`${path} is kept out of search engines`, async ({ request }) => {
      const response = await request.get(path);

      expect(await response.text()).toMatch(NOINDEX);
    });
  }

  test("the manifest answers as one, and every page links it", async ({
    request,
    page,
  }) => {
    const response = await request.get("/manifest.webmanifest");

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain(
      "application/manifest+json",
    );
    expect(await response.json()).toMatchObject({
      name: "Lore",
      start_url: "/",
      theme_color: "#010409",
    });

    await page.goto("/");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
      "href",
      "/manifest.webmanifest",
    );
  });
});
