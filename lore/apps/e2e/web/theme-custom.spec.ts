import type { Page } from "@playwright/test";
import { waitForHydration } from "alepha/testing/playwright";

import { expect, test } from "./_fixtures.ts";
import { registerAndVerify } from "./_helpers.ts";

const PASSWORD = "Passw0rd!custom-theme";

const emailFor = (name: string) =>
  `theme-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;

const setUi = async (page: Page, theme: string, vision = "normal") => {
  await page.context().addCookies([
    {
      name: "alepha-ui",
      value: encodeURIComponent(
        JSON.stringify({
          mode: "light",
          theme,
          vision,
          sidebar: { collapsed: false },
        }),
      ),
      url: new URL(page.url()).origin,
    },
  ]);
};

/**
 * A new member on their home page, under a built-in theme.
 */
const memberUnder = async (page: Page, name: string, theme: string) => {
  await registerAndVerify(page, emailFor(name), PASSWORD);
  await setUi(page, theme);
  await page.goto("/");
  await waitForHydration(page);
};

/**
 * What the page is painted with, read from the browser's own computed style.
 */
const painted = (page: Page) =>
  page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const title = document.querySelector("h1")!;
    return {
      background: getComputedStyle(document.body).backgroundColor,
      primary: root.getPropertyValue("--primary").trim(),
      radius: root.getPropertyValue("--radius").trim(),
      heading: getComputedStyle(title).fontFamily.split(",")[0],
    };
  });

const openThemes = async (page: Page) => {
  await page.getByLabel("Account menu").click();
  await page.getByRole("menuitem", { name: "Theme", exact: true }).click();
};

const dialogOf = (page: Page) => page.getByTestId("custom-theme-dialog");

const openNew = async (page: Page) => {
  await openThemes(page);
  await page.getByRole("menuitem", { name: "New custom theme…" }).click();
  await expect(dialogOf(page)).toBeVisible();
};

const fill = (page: Page, label: string, value: string) =>
  dialogOf(page).getByRole("textbox", { name: label, exact: true }).fill(value);

const save = async (page: Page) => {
  await dialogOf(page).getByRole("button", { name: "Save and use" }).click();
  await expect(dialogOf(page)).toBeHidden();
};

test.describe("custom theme", () => {
  test("is made from the menu, then painted before hydration and unchanged after it", async ({
    page,
  }) => {
    await memberUnder(page, "create", "forest");
    const before = await painted(page);

    await openNew(page);
    await fill(page, "Name", "Dusk");
    await fill(page, "Primary", "#aa3355");
    await fill(page, "Background", "#fff4e6");
    await dialogOf(page).getByRole("combobox", { name: "Headings" }).click();
    await page.getByRole("option", { name: "Cinzel" }).click();
    await dialogOf(page).getByRole("radio", { name: "0", exact: true }).click();
    // The page behind waits for the save.
    expect(await painted(page)).toEqual(before);
    await save(page);

    const expected = {
      background: "rgb(255, 244, 230)",
      primary: "#aa3355",
      radius: "0rem",
      heading: "Cinzel",
    };
    await expect.poll(() => painted(page)).toEqual(expected);

    // Every value the primary takes from the first frame on: a theme that
    // blinks back to its base while React takes over leaves a trace here.
    await page.addInitScript(() => {
      const seen: string[] = [];
      Object.assign(window, { __primaries: seen });
      document.addEventListener("DOMContentLoaded", () => {
        const root = document.documentElement;
        const read = () =>
          seen.push(getComputedStyle(root).getPropertyValue("--primary"));
        read();
        new MutationObserver(read).observe(root, {
          attributes: true,
          attributeFilter: ["class", "style", "data-theme-custom"],
        });
      });
    });
    const themesRead = page.waitForResponse((it) =>
      /_batch|lor\.themes/.test(it.url()),
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
    expect(await painted(page)).toEqual(expected);

    await waitForHydration(page);
    await themesRead;
    expect(await painted(page)).toEqual(expected);
    await openThemes(page);
    await expect(
      page.getByRole("menuitemradio", { name: "Dusk" }),
    ).toBeChecked();
    const seen = await page.evaluate(
      () => (window as unknown as { __primaries: string[] }).__primaries,
    );
    expect(seen.length).toBeGreaterThan(0);
    expect([...new Set(seen.map((it) => it.trim()))]).toEqual(["#aa3355"]);
  });

  test("is edited, then deleted, which goes back to its base", async ({
    page,
  }) => {
    await memberUnder(page, "edit", "forest");
    const base = await painted(page);
    await openNew(page);
    await fill(page, "Name", "Dusk");
    await fill(page, "Primary", "#aa3355");
    await save(page);

    await openThemes(page);
    await page.getByRole("menuitem", { name: "Edit Dusk…" }).click();
    await expect(dialogOf(page)).toBeVisible();
    await fill(page, "Name", "Dawn");
    await fill(page, "Primary", "#225588");
    await save(page);
    await expect
      .poll(async () => (await painted(page)).primary)
      .toBe("#225588");
    await page.goto("/");
    await waitForHydration(page);
    await openThemes(page);
    // Renamed in place: one theme, under its new name.
    await expect(
      page.getByRole("menuitemradio", { name: "Dawn" }),
    ).toBeChecked();
    await expect(page.getByRole("menuitemradio", { name: "Dusk" })).toHaveCount(
      0,
    );

    await page.getByRole("menuitem", { name: "Edit Dawn…" }).click();
    await dialogOf(page).getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(dialogOf(page)).toBeHidden();
    await expect.poll(() => painted(page)).toEqual(base);

    await page.goto("/");
    await waitForHydration(page);
    expect(await painted(page)).toEqual(base);
    await openThemes(page);
    await expect(page.getByText("Your themes")).toHaveCount(0);
  });

  test("leaves the browser on its base at sign-out, and comes back with the account", async ({
    page,
  }) => {
    const email = emailFor("signout");
    await registerAndVerify(page, email, PASSWORD);
    await setUi(page, "forest");
    await page.goto("/");
    await waitForHydration(page);
    await openNew(page);
    await fill(page, "Name", "Dusk");
    await save(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme-custom");

    await page.getByLabel("Account menu").click();
    await page.getByRole("menuitem", { name: "Logout" }).click();
    await expect(page.getByLabel("Account menu")).toHaveCount(0);

    await page.goto("/");
    await waitForHydration(page);
    const html = page.locator("html");
    await expect(html).toHaveClass(/theme-forest/);
    await expect(html).not.toHaveAttribute("data-theme-custom");
    expect(
      await page.evaluate(() => localStorage.getItem("alepha-ui-theme")),
    ).toBeNull();
    // A visitor has nowhere to keep a theme.
    await page.getByRole("button", { name: "Theme" }).click();
    await expect(page.getByText("Lavandula")).toBeVisible();
    await expect(page.getByText("New custom theme…")).toHaveCount(0);
  });

  test("based on Tangor, paints a primary button in its own colour", async ({
    page,
  }) => {
    await memberUnder(page, "tangor", "tangor");
    const button = page.locator('[class~="group/button"][class~="bg-primary"]');
    // Tangor's own is ink.
    await expect(button.first()).toHaveCSS(
      "background-color",
      "rgb(25, 25, 25)",
    );

    await openNew(page);
    await fill(page, "Primary", "#0a7d5a");
    await save(page);
    await expect(button.first()).toHaveCSS(
      "background-color",
      "rgb(10, 125, 90)",
    );
  });

  test("leaves its danger colour out in colour-blind mode", async ({
    page,
  }) => {
    await memberUnder(page, "cvd", "mona");
    const danger = () =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--danger")
          .trim(),
      );
    await openNew(page);
    await fill(page, "Danger", "#00ff00");
    await fill(page, "Primary", "#aa3355");
    await save(page);
    await expect.poll(danger).toBe("#00ff00");
    const id = await page.evaluate(
      () => JSON.parse(localStorage.getItem("alepha-ui-theme")!).theme.id,
    );

    await setUi(page, "mona", "cvd");
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const safe = await danger();
    expect(safe).toBe("#d55e00");

    // A browser that selects the theme again: the first frame, then React.
    await setUi(page, id, "cvd");
    await page.goto("/");
    await waitForHydration(page);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    for (const step of ["boot", "hydrated"]) {
      if (step === "hydrated") await waitForHydration(page);
      expect(await danger()).toBe(safe);
      expect((await painted(page)).primary).toBe("#aa3355");
    }
  });
});
