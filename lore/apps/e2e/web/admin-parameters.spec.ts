import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import { signInAsAdmin } from "./_helpers.ts";

/**
 * Admin > Parameters > Moderation, the list of blocked words (#Q6375): it
 * starts empty and has no choices of its own, so the field must take what is
 * typed, or nothing can ever be blocked.
 */
const open = async (page: Page) => {
  await page.goto("/admin/parameters?param=lore.moderation");
  const field = page.getByRole("combobox", { name: /blocked words/i });
  await expect(field).toBeVisible({ timeout: 15_000 });
  return field;
};

const save = async (page: Page) => {
  await page.keyboard.press("Escape");
  await expect(page.getByPlaceholder("Search…")).toHaveCount(0);
  await page.getByRole("button", { name: /save new version/i }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /save new version/i }).click();
  await expect(dialog).toHaveCount(0);
};

test("blocked words are typed, saved, removed, and the list emptied", async ({
  page,
}) => {
  await signInAsAdmin(page);

  let field = await open(page);
  await field.click();
  const search = page.getByPlaceholder("Search…");
  for (const entry of ["spam", "bad phrase"]) {
    await search.fill(entry);
    await page.getByRole("option", { name: `Create "${entry}"` }).click();
    await expect(page.getByRole("option", { name: entry })).toBeVisible();
  }
  await save(page);

  field = await open(page);
  await expect(field).toHaveText("spam, bad phrase");
  await field.click();
  await page.getByRole("option", { name: "spam" }).click();
  await save(page);

  field = await open(page);
  await expect(field).toHaveText("bad phrase");
  await field.click();
  await page.getByRole("option", { name: "bad phrase" }).click();
  await save(page);

  field = await open(page);
  await expect(field).toHaveText("None");
});
