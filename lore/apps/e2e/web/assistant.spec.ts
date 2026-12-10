import type { Page, Route } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * The assistant in Lore's chrome (#Q3211, #Q4898): the header button appears
 * when the project has `chat` on and a host engine, the panel floats over the
 * page's corner (#Q4269), a turn renders, a link in the reply navigates the
 * page under the conversation, and closing keeps a turn running, shown on the
 * header's button (#Q4563).
 *
 * The e2e server runs without a connected Bay host, so the browser is told a
 * host engine is available and the turn is scripted at the network:
 * `getAssistantStatus`, `listAssistantConversations`, and `sendAssistantMessage`.
 * Everything in the browser runs for real: the shell registry entries, the
 * floating panel, `useAssistantChat`, the reply's markdown and links, and the
 * page context a turn carries (#Q3972).
 */
const scriptAssistant = async (
  page: Page,
  reply: string,
  sent: unknown[] = [],
  hold?: Promise<void>,
) => {
  const scripted: Record<string, unknown> = {
    getAssistantStatus: {
      enabled: true,
      allowed: true,
    },
    listAssistantConversations: { items: [] },
  };

  await page.route("**/api/projects/*/chat/assistant/status", (route) =>
    route.fulfill({ json: scripted.getAssistantStatus }),
  );
  await page.route(
    "**/api/projects/*/chat/assistant/conversations**",
    (route) => route.fulfill({ json: scripted.listAssistantConversations }),
  );
  await page.route("**/api/_batch**", async (route: Route) => {
    const calls = (route.request().postDataJSON() ?? []) as Array<{
      action: string;
    }>;
    if (!calls.some((call) => call.action in scripted)) {
      return route.continue();
    }
    let response: Awaited<ReturnType<Route["fetch"]>>;
    let results: Array<Record<string, unknown>>;
    try {
      response = await route.fetch();
      results = (await response.json()) as Array<Record<string, unknown>>;
    } catch {
      return;
    }
    await route
      .fulfill({
        response,
        json: results.map((result, index) =>
          calls[index].action in scripted
            ? {
                action: calls[index].action,
                status: 200,
                data: scripted[calls[index].action],
              }
            : result,
        ),
      })
      .catch(() => {});
  });
  await page.route("**/api/projects/*/chat/assistant/send", async (route) => {
    const payload = route.request().postDataJSON() as { body?: string };
    sent.push(payload);
    // A held turn is one still running, for as long as the spec wants.
    await hold;
    const now = new Date().toISOString();
    const roomId = "00000000-0000-4000-8000-000000000001";
    return route.fulfill({
      status: 200,
      json: {
        roomId,
        message: {
          id: "00000000-0000-4000-8000-000000000011",
          roomId,
          createdAt: now,
          authorId: "00000000-0000-4000-8000-000000000099",
          body: payload.body ?? "",
          references: [],
          mentions: [],
          reactions: [],
          attachments: [],
        },
        answer: {
          id: "00000000-0000-4000-8000-000000000012",
          roomId,
          createdAt: now,
          agent: "lore",
          body: reply,
          references: [],
          agentRun: {
            status: "done",
            mentionerId: "00000000-0000-4000-8000-000000000099",
          },
          mentions: [],
          reactions: [],
          attachments: [],
        },
      },
    });
  });
};

test.describe("the assistant", () => {
  test("floats over the page, renders a turn, and its link navigates the page", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });

    const t = Date.now();
    await registerAndVerify(page, `ai${t}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, `AI${t}`.slice(0, 20));
    await setCapability(page, project.id, "chat", { enabled: true });
    await scriptAssistant(
      page,
      `Two quests are open. See [the quest list](/${project.slug}/quests).`,
    );

    await page.goto(`/${project.slug}`);
    await page.waitForLoadState("networkidle");

    const button = page.getByTestId("assistant-button");
    await expect(button).toBeVisible({ timeout: 15_000 });
    await button.click();

    const dock = page.getByTestId("ai-chat-float");
    await expect(dock).toBeVisible();
    // It is Lore talking (#Q4562): her name and portrait, no model named,
    // her listening mood over the prompts, and the composer ready to type.
    await expect(dock.getByRole("heading", { name: "Lore" })).toBeVisible();
    await expect(dock.getByTestId("assistant-portrait")).toBeVisible();
    await expect(dock.getByTestId("ai-chat-subtitle")).toHaveCount(0);
    await expect(dock.getByTestId("assistant-listening")).toBeVisible();
    await expect(
      dock.getByTestId("ai-chat-composer").locator("textarea"),
    ).toBeFocused();

    await dock
      .getByTestId("ai-chat-composer")
      .locator("textarea")
      .fill("What is open?");
    await dock
      .getByTestId("ai-chat-composer")
      .locator("textarea")
      .press("Enter");
    await expect(dock.getByText("Two quests are open.")).toBeVisible();

    await dock.getByTestId("assistant-link").click();
    await page.waitForURL((url) => url.pathname === `/${project.slug}/quests`);
    // The page changed under the conversation, which is still there.
    await expect(dock.getByText("Two quests are open.")).toBeVisible();

    // Project pages only: Home has no button at all (#Q4793), and no panel.
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("assistant-button")).toHaveCount(0);
    await expect(page.getByTestId("ai-chat-float")).toHaveCount(0);
  });

  test("on a use case's page, a turn about 'this use case' carries that use case (#Q3972)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    const t = Date.now();
    await registerAndVerify(page, `aiuc${t}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, `AU${t}`.slice(0, 20));
    await page.goto(`/${project.slug}`);
    await page.waitForLoadState("networkidle");
    await setCapability(page, project.id, "chat", { enabled: true });
    await setCapability(page, project.id, "plan", {
      options: { requirements: true },
    });
    const url = (await apiPath(page, "createUseCase")).replace(
      ":projectId",
      String(project.id),
    );
    const useCase = (await page.evaluate(async (url) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          title: "Apply a promo code",
          steps: [{ text: "Type the code SPRING" }],
          criteria: [{ text: "The discount shows before payment" }],
        }),
      });
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      return res.json();
    }, url)) as { number: number };

    const sent: Array<{ pageContext?: { page?: string; data?: any } }> = [];
    await scriptAssistant(page, "It lacks an expired-code criterion.", sent);
    await page.goto(
      `/${project.slug}/requirements/use-cases/${useCase.number}`,
    );
    await page.waitForLoadState("networkidle");
    await page.getByTestId("assistant-button").click();
    const dock = page.getByTestId("ai-chat-float");
    await expect(dock).toBeVisible();
    const composer = dock.getByTestId("ai-chat-composer").locator("textarea");
    await composer.fill("What is missing in this use case?");
    await composer.press("Enter");
    await expect(
      dock.getByText("It lacks an expired-code criterion."),
    ).toBeVisible();

    expect(sent).toHaveLength(1);
    expect(sent[0].pageContext?.page).toBe("useCase");
    expect(sent[0].pageContext?.data).toMatchObject({
      projectId: project.id,
      shown: {
        writtenBy: "project members",
        reference: `#U${useCase.number}`,
        title: "Apply a promo code",
      },
    });
  });

  test("closing keeps Lore answering: the card fades out, and the chat button shows the turn, then the answer (#Q4563, #Q4568)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    const t = Date.now();
    await registerAndVerify(page, `aiclose${t}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, `AC${t}`.slice(0, 20));
    await setCapability(page, project.id, "chat", { enabled: true });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await scriptAssistant(page, "Three quests are open.", [], held);

    await page.goto(`/${project.slug}`);
    await page.waitForLoadState("networkidle");
    const button = page.getByTestId("assistant-button");
    await expect(button).toBeVisible({ timeout: 15_000 });
    await button.click();
    const card = page.getByTestId("ai-chat-float");
    await expect(card).toBeVisible();

    // No help link and no minimize: history, new, full screen and close,
    // each named by a tooltip.
    const header = card.getByTestId("ai-chat-header");
    await expect(header.getByRole("button")).toHaveCount(4);
    await expect(header.getByRole("link")).toHaveCount(0);
    await header.getByRole("button", { name: "Close" }).hover();
    await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText(
      "Close",
    );

    const composer = card.getByTestId("ai-chat-composer").locator("textarea");
    await composer.fill("What is open?");
    await composer.press("Enter");

    // Closed mid-turn: the card fades away, no pill is left, and the
    // header's button turns its ring while Lore answers.
    await header.getByRole("button", { name: "Close" }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId("ai-chat-launcher")).toHaveCount(0);
    await expect(button).toHaveAttribute("data-activity", "running");
    await expect(page.getByTestId("assistant-button-ring")).toBeVisible();

    // The answer lands while closed: a dot says it waits to be read.
    release();
    await expect(button).toHaveAttribute("data-activity", "unread");
    await expect(page.getByTestId("assistant-button-dot")).toBeVisible();
    await expect(button).toHaveAccessibleName("Talk to Lore · Lore answered");

    // Reopened, the conversation is where it was, and the dot is gone.
    await button.click();
    await expect(card.getByText("Three quests are open.")).toBeVisible();
    await expect(button).toHaveAttribute("data-activity", "idle");
    await expect(page.getByTestId("assistant-button-dot")).toHaveCount(0);
  });

  test("shows no button while the project has no host engine", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const t = Date.now();
    await registerAndVerify(page, `aioff${t}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, `AO${t}`.slice(0, 20));
    await setCapability(page, project.id, "chat", { enabled: true });
    await page.goto(`/${project.slug}`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("assistant-button")).toHaveCount(0);
  });
});
