import { waitForHydration } from "alepha/testing/playwright";

import { expect, test } from "./_fixtures.ts";

const cookieValue = (mode: string, theme: string) =>
  encodeURIComponent(
    JSON.stringify({ mode, theme, sidebar: { collapsed: false } }),
  );

test.describe("theme no-flash", () => {
  test("dark mode + theme-lavandula applied before paint via boot script", async ({
    context,
    page,
    baseURL,
  }) => {
    await context.addCookies([
      {
        name: "alepha-ui",
        value: cookieValue("dark", "lavandula"),
        url: String(baseURL),
      },
    ]);

    await page.goto("/", { waitUntil: "domcontentloaded" });

    const klass = await page.evaluate(() => document.documentElement.className);
    expect(klass).toContain("dark");
    expect(klass).toContain("theme-lavandula");
  });

  // Tangor turns off its texture, its glow (#Q6583) and its
  // sheen (#Q6622). `body::before` is the
  // dotted pattern every page sits on.
  for (const { theme, mark, pattern } of [
    { theme: "tangor", mark: "off", pattern: "none" },
    { theme: "forest", mark: null, pattern: '""' },
  ]) {
    test(`theme-${theme} paints with texture, glow and sheen ${mark ?? "on"}`, async ({
      context,
      page,
      baseURL,
    }) => {
      await context.addCookies([
        {
          name: "alepha-ui",
          value: cookieValue("dark", theme),
          url: String(baseURL),
        },
      ]);

      const read = () =>
        page.evaluate(() => ({
          texture: document.documentElement.getAttribute("data-theme-texture"),
          glow: document.documentElement.getAttribute("data-theme-glow"),
          sheen: document.documentElement.getAttribute("data-theme-sheen"),
          pattern: getComputedStyle(document.body, "::before").content,
        }));
      const expected = { texture: mark, glow: mark, sheen: mark, pattern };

      await page.goto("/", { waitUntil: "domcontentloaded" });
      expect(await read()).toEqual(expected);

      await waitForHydration(page);
      expect(await read()).toEqual(expected);
    });
  }

  test("no dark class without cookie + system=light", async ({
    context,
    page,
  }) => {
    await context.clearCookies();
    await page.emulateMedia({ colorScheme: "light" });

    await page.goto("/", { waitUntil: "domcontentloaded" });

    const klass = await page.evaluate(() => document.documentElement.className);
    expect(klass).not.toContain("dark");
    expect(klass).not.toContain("theme-");
  });

  test("system=dark resolves to dark via prefers-color-scheme", async ({
    context,
    page,
  }) => {
    await context.clearCookies();
    await page.emulateMedia({ colorScheme: "dark" });

    await page.goto("/", { waitUntil: "domcontentloaded" });

    const klass = await page.evaluate(() => document.documentElement.className);
    expect(klass).toContain("dark");
  });

  // Regression for error #10596 (React #418 on the SSR'd home page). With
  // `mode = "system"` (no cookie) and a dark OS, `useResolvedColorMode` used to
  // resolve "light" on the server (no matchMedia) but "dark" on the client's
  // first render, so the color-mode toggle icon hydrated Sun↔Moon and React
  // threw a hydration mismatch. The home page is the only SSR'd route, so it is
  // the only place this can surface.
  test("system=dark home SSR hydrates without a React #418 mismatch", async ({
    context,
    page,
  }) => {
    await context.clearCookies();
    await page.emulateMedia({ colorScheme: "dark" });

    const mismatches: string[] = [];
    const isMismatch = (text: string) =>
      /react error #41[589]|#42[35]|hydrat|did ?n[o']t match/i.test(text);
    page.on("console", (msg) => {
      if (msg.type() === "error" && isMismatch(msg.text())) {
        mismatches.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      if (isMismatch(err.message)) mismatches.push(err.message);
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });

    // The assertion is a NEGATIVE — "no mismatch was logged" — so there is
    // nothing for Playwright's auto-retry to converge on: the check has to run
    // AFTER hydration or it passes for the wrong reason. This used to be a
    // fixed 500 ms sleep, which is slow when hydration is fast and a false
    // green when CI is loaded. `data-alepha-hydrated` is set by
    // `ReactBrowserRendererProvider` the moment React takes over the server
    // HTML, which is the condition the sleep was approximating.
    await waitForHydration(page);

    expect(mismatches).toEqual([]);
  });
});
