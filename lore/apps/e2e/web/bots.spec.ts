import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  confirmDialog,
  createProjectViaWizard,
  fillMarkdownEditor,
  newUserContext,
  openAccount,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * Bots, end to end (#E170, #Q4201, under Settings > Members > Bots since
 * #Q5262): the owner creates `@jarvis` from a sprite and a name (#Q5811),
 * then gives it a playbook, a model and tools on its own page (#Q5863); a
 * Member sees it and its playbook but cannot create or change one, by the
 * page or by the API.
 *
 * The e2e server runs with no Agent host attached here, so no agent answers in
 * this spec and the composer offers none: that is asserted too. Host-backed
 * runs, streaming, tool traces and server-held confirmation cards are covered
 * by `apps/e2e/web/assistant.spec.ts` against a scripted machine.
 */
test.describe("Bots", () => {
  test("the owner creates an agent with a playbook and a sprite, a member reads it and cannot create one", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await registerAndVerify(
      page,
      `agents-owner-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      "Agents",
      {
        capabilities: ["chat"],
      },
    );
    const member = await newUserContext(browser, baseURL!, "agents-member");
    try {
      await inviteAndAccept(page, member, slug);

      await page.goto(`/${slug}/settings/members/bots`);
      // AI is off on the e2e server: the page lists and edits, and says so.
      await expect(page.getByTestId("bots-ai-off")).toBeVisible();
      await expect(page.getByTestId("bots-empty")).toBeVisible();

      // Creating asks only a sprite and a name (#Q5863).
      await page.getByRole("button", { name: "New bot" }).click();
      const create = page.getByTestId("bot-create-form");
      await expect(create).toBeVisible();
      // Fifteen sprites to pick from, no upload.
      await expect(
        create.getByTestId("bot-sprite-picker").getByRole("radio"),
      ).toHaveCount(15);
      await expect(create.locator('input[type="file"]')).toHaveCount(0);
      await expect(create.getByTestId("bot-host")).toHaveCount(0);
      await create.getByTestId("bot-sprite-option-hoot").click();
      await create.getByTestId("bot-name").locator("input").fill("Lore");
      // `lore` is the built-in's, even with AI off: refused on its field.
      await create.getByTestId("bot-save").click();
      await expect(create.getByTestId("bot-name")).toContainText("built-in");
      await create.getByTestId("bot-name").locator("input").fill("Jarvis");
      const created = page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/bots"),
      );
      await create.getByTestId("bot-save").click();
      expect((await created).ok()).toBe(true);
      await expect(create).toBeHidden();

      // Then its own page, where the rest is configured.
      await expect(page).toHaveURL(
        new RegExp(`/${slug}/settings/bots/[0-9a-f-]{36}$`),
      );
      const form = page.getByTestId("bot-page");
      await expect(form).toBeVisible();
      await expect(form.getByRole("heading", { level: 1 })).toHaveText(
        "Jarvis",
      );
      await form.getByTestId("bot-model").getByRole("combobox").click();
      await page
        .getByRole("option", { name: "claude-haiku", exact: true })
        .click();
      await expect(form.getByTestId("bot-source")).toContainText("ai:chat");
      // The tools its playbook uses (#Q4430), picked in the multi-select:
      // the assistant's names are listed with AI off too.
      const tools = form.getByTestId("bot-tools");
      await tools.getByRole("combobox").click();
      await page
        .getByRole("option", { name: "quest_list", exact: true })
        .click();
      await page
        .getByRole("option", { name: "quest_get", exact: true })
        .click();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("option")).toHaveCount(0);
      await expect(tools).toContainText("2 tools");
      await fillMarkdownEditor(
        page,
        "Checking means: the feedback, then the errors.",
      );
      await page.screenshot({
        path: test.info().outputPath("bot-page-light.png"),
      });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.screenshot({
        path: test.info().outputPath("bot-page-dark.png"),
      });
      await page.emulateMedia({ colorScheme: "light" });
      const saved = page.waitForResponse(
        (r) =>
          r.request().method() === "PATCH" && /\/bots\/[^/]+$/.test(r.url()),
      );
      await form.getByTestId("bot-save").click();
      expect((await saved).ok()).toBe(true);
      const botUrl = page.url();

      await page.goto(`/${slug}/settings/bots`);
      const row = page.locator("tbody tr").filter({
        has: page.locator('[data-testid="bot-row"][data-handle="jarvis"]'),
      });
      await expect(row).toContainText("Jarvis");
      await expect(row).toContainText("claude-haiku-5-5");
      await expect(row).toContainText("2 tools");
      // The sprite it picked.
      await expect(
        row.getByTestId("bot-avatar").getByTestId("bot-sprite"),
      ).toHaveAttribute("data-sprite", "hoot");
      await page.screenshot({
        path: test.info().outputPath("bots-settings-light.png"),
      });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.screenshot({
        path: test.info().outputPath("bots-settings-dark.png"),
      });
      await page.emulateMedia({ colorScheme: "light" });

      // A Member reads the list and the playbook, and has no write control.
      await member.page.goto(`/${slug}/settings/members/bots`);
      const theirs = member.page.locator("tbody tr").filter({
        has: member.page.locator(
          '[data-testid="bot-row"][data-handle="jarvis"]',
        ),
      });
      await expect(theirs).toBeVisible();
      await expect(
        member.page.getByRole("button", { name: "New bot" }),
      ).toHaveCount(0);
      await expect(
        theirs.getByRole("button", { name: /row actions/i }),
      ).toHaveCount(0);
      // Its page opens to them, read-only: nothing to save.
      await member.page.goto(botUrl);
      await expect(member.page.getByTestId("bot-page")).toBeVisible();
      await expect(member.page.getByTestId("bot-save")).toHaveCount(0);
      // Nor through the API: bot:manage is the owner's and the Admin's.
      const createUrl = (await apiPath(member.page, "createBot")).replace(
        ":projectId",
        String(projectId),
      );
      const status = await member.page.evaluate(async (url) => {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ name: "Friday" }),
        });
        return r.status;
      }, createUrl);
      expect(status).toBe(403);

      // With AI off the composer offers no agent, the project's own included.
      await member.page.goto(`/${slug}/chat/general`);
      const composer = member.page.getByRole("combobox");
      await composer.click();
      await composer.pressSequentially("@ja");
      await expect(
        member.page.locator('[role="option"][data-handle="Jarvis"]'),
      ).toHaveCount(0);

      // Deleting asks, then frees the name.
      await page.goto(`/${slug}/settings/members/bots`);
      await row.getByRole("button", { name: /row actions/i }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      await confirmDialog(page, "Delete bot");
      await expect(row).toHaveCount(0);
    } finally {
      await member.ctx.close();
    }
  });
});

/**
 * A long playbook must not push Save out of reach (#Q4238): at the reporter's
 * 1920x929, on the bot's page (#Q5863), the save bar stays pinned to the
 * bottom of the viewport, and saves.
 */
test.describe("Bot page", () => {
  test("a long playbook keeps Save on screen", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1920, height: 929 });
    await registerAndVerify(
      page,
      `agents-long-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Long playbook", {
      capabilities: ["chat"],
    });
    await page.goto(`/${slug}/settings/bots`);
    await page.getByRole("button", { name: "New bot" }).click();
    const create = page.getByTestId("bot-create-form");
    await create.getByTestId("bot-name").locator("input").fill("Bruce");
    await create.getByTestId("bot-save").click();
    const form = page.getByTestId("bot-page");
    await expect(form).toBeVisible();
    // Inserted in one go: typing it key by key would take a minute, and
    // Enter would continue the list markup.
    const playbook = Array.from(
      { length: 120 },
      (_, i) => `Step ${i + 1}: inspect the next part of the project.`,
    ).join("\n");
    const editor = form.locator(".lore-md-edit .cm-content");
    await editor.waitFor({ state: "visible", timeout: 10_000 });
    await editor.click();
    await page.keyboard.insertText(playbook);
    await expect(editor).toContainText("Step 120:");

    const save = form.getByTestId("bot-save");
    await expect(save).toBeInViewport();
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && /\/bots\/[^/]+$/.test(r.url()),
    );
    await save.click();
    expect((await saved).ok()).toBe(true);
  });
});

const inviteAndAccept = async (
  owner: Page,
  member: { page: Page; email: string },
  slug: string,
): Promise<void> => {
  await owner.goto(`/${slug}/settings/members`);
  await owner.waitForLoadState("domcontentloaded");
  await owner.getByRole("button", { name: /^invite$/i }).click();
  await owner.getByPlaceholder("user@example.com").fill(member.email);
  const invited = owner.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/invitations"),
    { timeout: 20_000 },
  );
  await owner.getByRole("button", { name: /send invitation/i }).click();
  expect((await invited).ok()).toBe(true);
  await expect(async () => {
    const entries = await member.page.evaluate(async () => {
      const r = await fetch("/api/inbox", { credentials: "include" });
      const page = (await r.json()) as { items?: { href?: string }[] };
      return (page.items ?? []).map((it) => it.href);
    });
    expect(entries).toContain("/?account=invitations");
  }).toPass({ timeout: 60_000 });
  await openAccount(member.page, "invitations");
  await member.page.waitForLoadState("domcontentloaded");
  const accepted = member.page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      /\/api\/invitations\/[^/]+\/accept$/.test(r.url()),
    { timeout: 20_000 },
  );
  await member.page.getByRole("button", { name: /^accept$/i }).click();
  expect((await accepted).ok()).toBe(true);
};
