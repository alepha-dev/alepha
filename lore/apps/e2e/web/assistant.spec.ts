import type { Page, Route } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  apiPost,
  createMachineInProject,
  createProjectViaWizard,
  type PlayedMachine,
  playMachine,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * The assistant in Lore's chrome (#Q3211, #Q4898): the header button appears
 * when the project has `chat` on and a host engine, the panel floats over the
 * page's corner (#Q4269), a turn renders, a link in the reply navigates the
 * page under the conversation, and closing keeps a turn running, shown on the
 * Agents mode's dot in the sidebar (#Q4563, #Q6130).
 *
 * The e2e server runs without a connected machine, so the browser is told a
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
  session: Record<string, unknown> = {},
) => {
  const scripted: Record<string, unknown> = {
    getAssistantStatus: {
      enabled: true,
      allowed: true,
    },
    listAssistantConversations: { items: [] },
    getAssistantSession: {
      agent: "lore",
      machineSlug: "vps-1",
      runner: "claude",
      model: "claude-sonnet-5-5",
      availableModels: [],
      source: "read",
      defaultSource: "read",
      skills: [],
      warm: true,
      activeStatus: "idle",
      ...session,
    },
  };

  await page.route("**/api/projects/*/chat/assistant/status", (route) =>
    route.fulfill({ json: scripted.getAssistantStatus }),
  );
  await page.route(
    "**/api/projects/*/chat/assistant/conversations**",
    (route) => route.fulfill({ json: scripted.listAssistantConversations }),
  );
  await page.route("**/api/projects/*/chat/assistant/session**", (route) =>
    route.fulfill({ json: scripted.getAssistantSession }),
  );
  // The scripted turn, whichever way the browser sends it.
  const answer = async (payload: { body?: string }) => {
    sent.push(payload);
    // A held turn is one still running, for as long as the spec wants.
    await hold;
    const now = new Date().toISOString();
    const roomId = "00000000-0000-4000-8000-000000000001";
    return {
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
    };
  };
  // A call made within 10 ms of another joins it in one `/api/_batch`
  // request, the send included: a send batched with a read the panel made
  // as it opened went to the real server, which has no host engine, and no
  // reply ever came (#Q5017). Every scripted action is answered here too, and
  // only the others reach the server.
  const isScripted = (action: string) =>
    action in scripted || action === "sendAssistantMessage";
  await page.route("**/api/_batch**", async (route: Route) => {
    const calls = (route.request().postDataJSON() ?? []) as Array<{
      action: string;
      body?: { body?: string };
    }>;
    if (!calls.some((call) => isScripted(call.action))) {
      return route.continue();
    }
    const forward = calls.filter((call) => !isScripted(call.action));
    let response: Awaited<ReturnType<Route["fetch"]>> | undefined;
    let forwarded: Array<Record<string, unknown>> = [];
    if (forward.length > 0) {
      try {
        response = await route.fetch({ postData: JSON.stringify(forward) });
        forwarded = (await response.json()) as Array<Record<string, unknown>>;
      } catch {
        return;
      }
    }
    const results: Array<Record<string, unknown>> = [];
    for (const call of calls) {
      if (!isScripted(call.action)) {
        results.push(forwarded.shift() ?? {});
        continue;
      }
      results.push({
        action: call.action,
        status: 200,
        data:
          call.action === "sendAssistantMessage"
            ? await answer(call.body ?? {})
            : scripted[call.action],
      });
    }
    await route
      .fulfill(response ? { response, json: results } : { json: results })
      .catch(() => {});
  });
  await page.route("**/api/projects/*/chat/assistant/send", async (route) =>
    route.fulfill({
      status: 200,
      json: await answer(route.request().postDataJSON() as { body?: string }),
    }),
  );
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
    await expect(composer).toBeFocused();
    await composer.fill("What is missing in this use case?");
    await composer.press("Enter");
    // Sent first, then rendered: a missed send and a slow render fail apart.
    await expect.poll(() => sent.length).toBe(1);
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

  test("closing keeps Lore answering: the card fades out, and the Agents mode shows the turn, then the answer (#Q4563, #Q4568)", async ({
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
    // Agents mode's dot says Lore answers. The header's button, a shortcut to
    // ask, says nothing (#Q6130).
    const dot = page
      .getByTestId("project-mode-switch")
      .locator('[data-slot="project-mode-dot"]');
    await header.getByRole("button", { name: "Close" }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId("ai-chat-launcher")).toHaveCount(0);
    await expect(dot).toHaveAttribute("data-state", "running");
    await expect(button).toHaveAccessibleName("Talk to Lore");

    // The answer lands while closed: a dot says it waits to be read.
    release();
    await expect(dot).toHaveAttribute("data-state", "unread");
    await expect(button).toHaveAccessibleName("Talk to Lore");
    await expect(button.locator('[aria-hidden="true"]:not(svg)')).toHaveCount(
      0,
    );

    // Reopened, the conversation is where it was, and the dot is gone.
    await button.click();
    await expect(card.getByText("Three quests are open.")).toBeVisible();
    await expect(dot).toHaveCount(0);
  });

  test("a phone's + menu opens a new session (#Q6095)", async ({ page }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    await page.setViewportSize({ width: 411, height: 785 });
    await registerAndVerify(page, `phone${ts}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(
      page,
      `Phone${ts}`.slice(0, 20),
      { capabilities: ["plan", "chat"] },
    );
    await scriptAssistant(page, "Hello.");
    await page.goto(`/${slug}/quests`);

    const bar = page.getByRole("navigation", { name: "Main" });
    await expect(bar).toBeVisible();
    await bar.getByRole("button", { name: "Create" }).click();
    await page.getByRole("menuitem", { name: "New session" }).click();
    await page.waitForURL(`**/${slug}/sessions/new**`);
    await expect(page.getByPlaceholder("Ask Lore")).toBeFocused();
  });

  test("a phone's new session shows its model, source and machine whole, clear of the mic and Send (#Q6865)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    await page.setViewportSize({ width: 390, height: 844 });
    await registerAndVerify(page, `pills${ts}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(
      page,
      `Pills${ts}`.slice(0, 20),
      { capabilities: ["plan", "chat"] },
    );
    await scriptAssistant(page, "Hello.", [], undefined, {
      defaultModel: "claude-sonnet-5-5",
      machineId: "00000000-0000-4000-8000-0000000000a1",
      machines: [
        { id: "00000000-0000-4000-8000-0000000000a1", slug: "vps-1" },
        {
          id: "00000000-0000-4000-8000-0000000000a2",
          slug: "production-frankfurt-build-machine-02",
        },
      ],
    });
    await page.goto(`/${slug}/quests`);
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("button", { name: "Create" })
      .click();
    await page.getByRole("menuitem", { name: "New session" }).click();
    await page.waitForURL(`**/${slug}/sessions/new**`);

    const machinePill = page.getByTestId("assistant-pill-machine");
    const controls = [
      "assistant-pill-machine",
      "assistant-pill-model",
      "assistant-pill-source",
      "assistant-composer-more",
      "assistant-composer-dictate",
      "assistant-composer-send",
    ];
    // Every box in one read: measured one by one, a box from before the
    // composer was laid out again is compared with one from after (#Q6932).
    const measure = () =>
      page.evaluate(
        (ids) =>
          ids.map((id) => {
            const el = document.querySelector(`[data-testid="${id}"]`);
            const box = el?.getBoundingClientRect();
            return {
              id,
              left: box?.left ?? 0,
              right: box?.right ?? 0,
              top: box?.top ?? 0,
              bottom: box?.bottom ?? 0,
              width: box?.width ?? 0,
              text: el?.querySelector(".truncate")?.clientWidth ?? 0,
            };
          }),
        controls,
      );
    const expectClear = async () => {
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        for (const control of controls) {
          await expect(page.getByTestId(control)).toBeVisible();
        }
        await expect(async () => {
          const boxes = await measure();
          // Settled: the same two frames later.
          await page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
          expect(await measure()).toEqual(boxes);
          for (const [index, box] of boxes.entries()) {
            const at = `at ${width}px: ${JSON.stringify(box)}`;
            expect(box.width, at).toBeGreaterThan(0);
            expect(box.left, at).toBeGreaterThanOrEqual(0);
            expect(box.right, at).toBeLessThanOrEqual(width);
            for (const other of boxes.slice(index + 1)) {
              const apart =
                box.right <= other.left + 0.5 ||
                other.right <= box.left + 0.5 ||
                box.bottom <= other.top + 0.5 ||
                other.bottom <= box.top + 0.5;
              expect(
                apart,
                `${box.id} and ${other.id} overlap ${at} ${JSON.stringify(other)}`,
              ).toBe(true);
            }
          }
          // Cut, a long name still says more than its first letters.
          const [machine, model, source] = boxes;
          for (const pill of [machine, model, source]) {
            expect(pill.width, `${pill.id} at ${width}px`).toBeGreaterThan(50);
          }
          expect(machine.text, `the machine at ${width}px`).toBeGreaterThan(20);
          expect(model.text, `the model at ${width}px`).toBeGreaterThan(35);
        }).toPass({ timeout: 10_000 });
      }
    };
    // Measured in the page's own font, not the one shown while it loads.
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await expectClear();

    await machinePill.click();
    await page
      .getByTestId(
        "assistant-pill-machine-production-frankfurt-build-machine-02",
      )
      .click();
    await expect(machinePill).toContainText("production");
    await expectClear();
  });

  test("a phone's Bots page shows the project's logo, and switches bot from its bar (#Q6112)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    await page.setViewportSize({ width: 411, height: 785 });
    await registerAndVerify(page, `bots${ts}@example.com`, "GoodPassw0rd");
    const { id, slug } = await createProjectViaWizard(
      page,
      `Bots${ts}`.slice(0, 20),
      { capabilities: ["plan", "chat"] },
    );
    await apiCall(
      page,
      "createBot",
      "POST",
      { projectId: id },
      { name: "Mimi", prePrompt: "Answer in one line." },
    );
    await scriptAssistant(page, "Hello.");
    // The project's real bots, as a server with a host engine answers them.
    await page.route("**/api/projects/*/bots", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as object;
      await route.fulfill({ response, json: { ...json, enabled: true } });
    });
    // Reached from the page: the engine is scripted in the browser only, and
    // the server would answer 404.
    await page.goto(`/${slug}/quests`);
    const bar = page.getByRole("navigation", { name: "Main" });
    await bar.getByRole("button", { name: "Create" }).click();
    await page.getByRole("menuitem", { name: "New session" }).click();
    await page.waitForURL(`**/${slug}/sessions/new**`);

    // The header: the logo and the section, never the bot, which the page's
    // own bar names.
    const header = page.locator('[data-slot="app-shell-topbar"]');
    await expect(header.getByTestId("project-monogram")).toBeVisible();
    await expect(header.getByText("Sessions", { exact: true })).toBeVisible();
    await expect(header.getByText("Lore", { exact: true })).toBeHidden();
    await expect(page.getByTestId("assistant-button")).toBeHidden();
    await expect(page.getByTestId("assistant-float-button")).toBeHidden();

    const bot = page.getByTestId("agents-bot-switch");
    await expect(bot).toHaveText("Lore");
    await bot.click();
    await page
      .getByTestId("agents-bot-switch-option")
      .filter({ hasText: "Mimi" })
      .click();
    await expect(bot).toHaveText("Mimi");
    await expect(page.getByPlaceholder("Ask Mimi")).toBeVisible();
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

  test("Agents mode opens on Folio panes by URL, shares the float conversation, and floats back to Project (#Q5579)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const t = Date.now();
    await registerAndVerify(page, `agentsmode${t}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, `AM${t}`.slice(0, 20));
    await setCapability(page, project.id, "chat", { enabled: true });
    await scriptAssistant(page, "Checked the repo and everything looks green.");

    await page.goto(`/${project.slug}`);
    await page.waitForLoadState("networkidle");

    // Start a turn in the floating card.
    await page.getByTestId("assistant-button").click();
    const dock = page.getByTestId("ai-chat-float");
    await expect(dock).toBeVisible();
    const composer = dock.getByTestId("ai-chat-composer").locator("textarea");
    await composer.fill("Status check?");
    await composer.press("Enter");
    await expect(
      dock.getByText("Checked the repo and everything looks green."),
    ).toBeVisible();

    // Expand from the float into Agents mode: URL becomes /sessions/<conversationId>,
    // float closes, Agents sidebar and Folio workspace panes appear.
    const expandBtn = dock.getByTestId("ai-chat-maximize");
    await expect(expandBtn).toHaveAccessibleName("Open in Agents");
    await expandBtn.click();
    await page.waitForURL(
      (url) =>
        url.pathname ===
        `/${project.slug}/sessions/00000000-0000-4000-8000-000000000001`,
    );
    await expect(page.getByTestId("ai-chat-float")).toHaveCount(0);
    await expect(page.getByTestId("agents-workspace")).toBeVisible();
    await expect(page.getByTestId("assistant-harness-rail")).toBeVisible();
    await expect(
      page.getByTestId("assistant-harness-inspector-pane"),
    ).toBeVisible();
    await expect(
      page.getByText("Checked the repo and everything looks green."),
    ).toBeVisible();

    // Collapse the inspector to its PaneRail and reopen.
    await page.getByTestId("assistant-inspector-collapse").click();
    await expect(
      page.getByTestId("assistant-harness-inspector-pane"),
    ).toHaveCount(0);
    await expect(page.getByTestId("assistant-inspector-rail")).toBeVisible();
    await page.getByTestId("assistant-inspector-rail").click();
    await expect(
      page.getByTestId("assistant-harness-inspector-pane"),
    ).toBeVisible();

    // Float returns to Project mode with the same conversation open in the float card.
    await page.getByTestId("assistant-float-button").click();
    await page.waitForURL((url) => url.pathname === `/${project.slug}`);
    await expect(page.getByTestId("ai-chat-float")).toBeVisible();
    await expect(
      page
        .getByTestId("ai-chat-float")
        .getByText("Checked the repo and everything looks green."),
    ).toBeVisible();

    // The Bots tab never leads back to that session: to New session (#Q6855).
    const botsTab = page
      .getByTestId("project-mode-switch")
      .getByRole("link", { name: /^Bots/ });
    await expect(botsTab).toHaveAttribute(
      "href",
      `/${project.slug}/sessions/new`,
    );
    await botsTab.click();
    await page.waitForURL(
      (url) => url.pathname === `/${project.slug}/sessions/new`,
    );
    await expect(
      page.getByText("Checked the repo and everything looks green."),
    ).toHaveCount(0);
  });

  test("pinning a session in Agents sidebar moves it to Pinned and persists across reload (#Q5590)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const t = Date.now();
    await registerAndVerify(page, `pinagent${t}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, `PA${t}`.slice(0, 20));
    await setCapability(page, project.id, "chat", { enabled: true });

    const convId = "00000000-0000-4000-8000-000000000001";
    let pinnedAt: string | undefined;
    const nowIso = new Date().toISOString();

    const makeList = () => ({
      items: [
        {
          id: convId,
          title: "Check release notes",
          updatedAt: nowIso,
          agent: "lore",
          status: "idle",
          warm: false,
          pinned: Boolean(pinnedAt),
          ...(pinnedAt ? { pinnedAt } : {}),
        },
      ],
      hasMore: false,
    });

    const sessionPayload = {
      agent: "lore",
      machineSlug: "vps-1",
      runner: "claude",
      model: "claude-sonnet-5-5",
      availableModels: [],
      source: "read",
      defaultSource: "read",
      skills: [],
      warm: false,
      activeStatus: "idle",
    };

    const handlePin = (pinned: boolean) => {
      pinnedAt = pinned ? new Date().toISOString() : undefined;
      return {
        id: convId,
        pinned,
        ...(pinnedAt ? { pinnedAt } : {}),
      };
    };

    await page.route("**/api/projects/*/chat/assistant/status", (route) =>
      route.fulfill({ json: { enabled: true, allowed: true } }),
    );
    await page.route(
      "**/api/projects/*/chat/assistant/conversations**",
      (route) => route.fulfill({ json: makeList() }),
    );
    // Registered AFTER conversations** so Playwright's LIFO matching hits /pin first.
    await page.route(
      "**/api/projects/*/chat/assistant/conversations/*/pin",
      (route) => {
        const body = route.request().postDataJSON() as { pinned: boolean };
        return route.fulfill({ json: handlePin(body.pinned) });
      },
    );
    await page.route("**/api/projects/*/chat/assistant/session**", (route) =>
      route.fulfill({ json: sessionPayload }),
    );
    await page.route("**/api/projects/*/chat/rooms/*/messages**", (route) =>
      route.fulfill({ json: { items: [], hasMore: false } }),
    );
    // Alepha batches concurrent queries into `/api/_batch`; intercept there too.
    const scriptedActions = new Set([
      "getAssistantStatus",
      "listAssistantConversations",
      "getAssistantSession",
      "setAssistantConversationPinned",
      "listChatMessages",
    ]);
    await page.route("**/api/_batch**", async (route: Route) => {
      const calls = (route.request().postDataJSON() ?? []) as Array<{
        action: string;
        body?: { pinned?: boolean };
      }>;
      if (!calls.some((call) => scriptedActions.has(call.action))) {
        return route.continue();
      }
      const forward = calls.filter((call) => !scriptedActions.has(call.action));
      let response: Awaited<ReturnType<Route["fetch"]>> | undefined;
      let forwarded: Array<Record<string, unknown>> = [];
      if (forward.length > 0) {
        try {
          response = await route.fetch({ postData: JSON.stringify(forward) });
          forwarded = (await response.json()) as Array<Record<string, unknown>>;
        } catch {
          return;
        }
      }
      const results: Array<Record<string, unknown>> = [];
      for (const call of calls) {
        if (!scriptedActions.has(call.action)) {
          results.push(forwarded.shift() ?? {});
          continue;
        }
        const data =
          call.action === "getAssistantStatus"
            ? { enabled: true, allowed: true }
            : call.action === "listAssistantConversations"
              ? makeList()
              : call.action === "getAssistantSession"
                ? sessionPayload
                : call.action === "setAssistantConversationPinned"
                  ? handlePin(Boolean(call.body?.pinned))
                  : { items: [], hasMore: false };
        results.push({ action: call.action, status: 200, data });
      }
      await route
        .fulfill(response ? { response, json: results } : { json: results })
        .catch(() => {});
    });

    // Navigate via Project mode so the mocked browser routes satisfy Agents'
    // client-side loader (direct SSR goto cannot hit Playwright's page.route).
    const openAgents = async () => {
      await page.goto(`/${project.slug}`);
      await page.waitForLoadState("networkidle");
      await page
        .getByTestId("project-mode-switch")
        .getByRole("link", { name: /^Bots/ })
        .click();
      await page.waitForURL((url) =>
        url.pathname.startsWith(`/${project.slug}/sessions`),
      );
    };

    await openAgents();
    await expect(page.getByTestId("agents-group-today")).toContainText(
      "Check release notes",
      { timeout: 15_000 },
    );

    // Pin from the row's `...` menu.
    await page
      .getByTestId("agents-group-today")
      .getByTestId("assistant-rail-actions")
      .click();
    await page.getByTestId("assistant-rail-pin-action").click();
    await expect(page.getByTestId("agents-group-pinned")).toContainText(
      "Check release notes",
      { timeout: 15_000 },
    );

    // Reload from scratch: still under Pinned.
    await openAgents();
    await expect(page.getByTestId("agents-group-pinned")).toContainText(
      "Check release notes",
      { timeout: 15_000 },
    );
  });
});

const apiCall = async <T>(
  page: Page,
  action: string,
  method: string,
  path: Record<string, string | number>,
  body?: unknown,
): Promise<T> => {
  let url = await apiPath(page, action);
  for (const [key, value] of Object.entries(path)) {
    url = url.replace(`:${key}`, String(value));
  }
  return (await page.evaluate(
    async ({ url, method, body }) => {
      const r = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      return r.status === 204 ? null : r.json();
    },
    { url, method, body },
  )) as T;
};

/**
 * Scripted machine for a host-backed bot turn (#E202, #Q4903):
 * announces Claude Code with a chat lane, pulls the real `job-run` spec and
 * its minted chat job key, streams a Claude `tool_use` + `tool_result` +
 * `text_delta`, triggers a real server-held MCP confirmation card via
 * `quest_delete`, waits for `job-message` after the member clicks Approve,
 * executes the approved `quest_delete`, and streams the final reply.
 */
const playChatMachine = (
  baseURL: string,
  token: string,
  target: { projectId: number; questShortId: number },
): Promise<PlayedMachine> => {
  let jobCommandId = "";
  let stdoutOffset = 0;
  let mcpUrl = "";
  let jobKey = "";

  const sendStdout = (
    machine: PlayedMachine,
    commandId: string,
    events: unknown[],
  ) => {
    const data = `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
    const offset = stdoutOffset;
    stdoutOffset += Buffer.byteLength(data, "utf8");
    machine.send({
      type: "log",
      id: commandId,
      stream: "stdout",
      offset,
      data,
    });
  };

  const callMcp = async (name: string, args: Record<string, unknown>) => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${jobKey}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`MCP ${name} ${res.status}: ${text}`);
    }
    return text;
  };

  const runJob = async (machine: PlayedMachine, commandId: string) => {
    const spec = await machine.jobSpec(commandId);
    jobKey = spec.key;
    mcpUrl = spec.mcpUrl;

    // Stream a tool call + result + partial text delta.
    const firstText = `Found #Q${target.questShortId}. Please confirm deleting it.`;
    sendStdout(machine, commandId, [
      {
        type: "stream_event",
        event: {
          type: "content_block_start",
          content_block: {
            type: "tool_use",
            id: "toolu_list_1",
            name: "mcp__lore__quest_list",
          },
        },
      },
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_list_1",
              name: "mcp__lore__quest_list",
              input: { project: target.projectId },
            },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_list_1",
              content: JSON.stringify({
                items: [{ shortId: target.questShortId }],
              }),
            },
          ],
        },
      },
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: firstText },
        },
      },
    ]);

    // Call destructive `quest_delete` over real MCP so Lore holds the card.
    await callMcp("quest_delete", {
      project: target.projectId,
      shortId: target.questShortId,
    });

    // Finish turn 1 while keeping the chat session job open for `job-message`.
    sendStdout(machine, commandId, [
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: firstText,
      },
    ]);
  };

  return playMachine(baseURL, token, {
    onCommand: async (command, machine) => {
      if (command.kind === "job-run") {
        jobCommandId = command.id;
        stdoutOffset = 0;
        machine.send({ type: "ack", id: command.id, status: "running" });
        await runJob(machine, command.id);
        return;
      }

      if (command.kind === "job-message") {
        machine.send({ type: "ack", id: command.id, status: "done" });
        await callMcp("quest_delete", {
          project: target.projectId,
          shortId: target.questShortId,
        });
        const doneText = "Done: quest removed.";
        sendStdout(machine, jobCommandId, [
          {
            type: "stream_event",
            event: {
              type: "content_block_delta",
              delta: { type: "text_delta", text: doneText },
            },
          },
          {
            type: "result",
            subtype: "success",
            is_error: false,
            result: doneText,
          },
        ]);
      }
    },
  });
};

test.describe("host-backed bot", () => {
  test("creates an agent on a scripted host, streams a reply with a tool trace, and approves a held write card (#Q4903)", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });

    const t = Date.now();
    await registerAndVerify(page, `hostchat${t}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, `HC${t}`.slice(0, 20), {
      capabilities: ["chat", "plan", "ship"],
    });
    const quest = await apiPost<{ shortId: number }>(page, "createQuest", {
      projectId: project.id,
      title: `Temporary task ${t}`,
      description: "Created to test a server-held confirmation card",
      area: "Main",
      priority: "low",
      objectives: [],
      attachments: [],
    });

    const { token } = await createMachineInProject(
      page,
      baseURL!,
      project.id,
      "agent-chat",
    );
    const host = await playChatMachine(baseURL!, token, {
      projectId: project.id,
      questShortId: quest.shortId,
    });

    try {
      await apiCall(
        page,
        "createAccount",
        "POST",
        { projectId: project.id },
        {
          name: "team",
          provider: "claude",
          config: { kind: "subscription" },
          secret: "sk-ant-oat01-e2e-chat-0000",
        },
      );

      // Wait until the scripted inventory has registered its chat lane.
      await expect
        .poll(
          async () =>
            (
              await apiCall<{
                items: Array<{ slug: string; maxChatJobs?: number | null }>;
              }>(page, "listProjectAgentHosts", "GET", {
                projectId: project.id,
              })
            ).items.find((it) => it.slug === "agent-chat")?.maxChatJobs ?? null,
          { timeout: 30_000 },
        )
        .toBe(2);

      // Create `@ops` through Settings > Members > Bots.
      await page.goto(`/${project.slug}/settings/members/bots`);
      await page.waitForLoadState("networkidle");
      await expect(page.getByTestId("bots-ai-off")).toHaveCount(0);
      await page.getByRole("button", { name: "New bot" }).click();
      const form = page.getByTestId("bot-create-form");
      await expect(form).toBeVisible();
      await form.getByTestId("bot-name").locator("input").fill("Ops");
      await form.getByTestId("bot-save").click();
      await expect(form).toBeHidden({ timeout: 15_000 });
      // Created, its page opens (#Q5863).
      await expect(
        page.getByTestId("bot-page").getByRole("heading", { level: 1 }),
      ).toHaveText("Ops");

      // Mention `@ops` in #general and observe streamed text, trace and card.
      await page.goto(`/${project.slug}/chat/general`);
      const composer = page.getByTestId("chat-composer");
      await expect(composer).toBeVisible({ timeout: 15_000 });
      await composer.fill(`@ops delete quest #Q${quest.shortId}`);
      await composer.press("Enter");

      await expect(page.getByText("Please confirm deleting it.")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("bot-trace")).toContainText("Read 1 quest");

      const card = page.getByTestId("assistant-confirm");
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText(`Deletes quest ${quest.shortId}`);
      await card.getByRole("button", { name: "Approve" }).click();

      // Card resolves, final reply appears, and the quest is deleted for real.
      await expect(card).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByText("Done: quest removed.")).toBeVisible({
        timeout: 30_000,
      });
      await expect
        .poll(
          async () => {
            const url = (await apiPath(page, "getQuests")).replace(
              ":projectId",
              String(project.id),
            );
            const data = await page.evaluate(async (u) => {
              const r = await fetch(u, { credentials: "include" });
              return r.json() as Promise<{
                items?: Array<{ shortId: number }>;
              }>;
            }, url);
            return (data.items ?? []).some(
              (item) => item.shortId === quest.shortId,
            );
          },
          { timeout: 15_000 },
        )
        .toBe(false);
    } finally {
      await host.close();
    }
  });

  test("runs a prompt in a Job Agent Session, steers mid-run with a file, resumes on reply, and redirects /jobs/:id (#E236, #Q5600)", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });

    const t = Date.now();
    await registerAndVerify(page, `job-sess-${t}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, `JS${t}`.slice(0, 20), {
      capabilities: ["plan", "prompts"],
    });

    const apiCall = async <T>(
      action: string,
      method: string,
      path: Record<string, string | number>,
      body?: unknown,
    ): Promise<T> => {
      let url = await apiPath(page, action);
      for (const [key, value] of Object.entries(path)) {
        url = url.replace(`:${key}`, String(value));
      }
      return (await page.evaluate(
        async ({ url, method, body }) => {
          const r = await fetch(url, {
            method,
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
          return r.status === 204 ? null : r.json();
        },
        { url, method, body },
      )) as T;
    };

    const { token } = await createMachineInProject(
      page,
      baseURL!,
      project.id,
      "agent-job-e2e",
    );

    const jobMessages: string[] = [];
    let releaseFirstJob!: () => void;
    const firstJobHold = new Promise<void>((resolve) => {
      releaseFirstJob = resolve;
    });
    let runCount = 0;

    const host = await playMachine(baseURL!, token, {
      onCommand: async (command, m) => {
        if (command.kind === "job-message") {
          const payload = command.payload as { message?: string };
          jobMessages.push(payload.message ?? "");
          m.send({ type: "ack", id: command.id, status: "done" });
          releaseFirstJob();
          return;
        }
        if (command.kind !== "job-run") {
          m.send({ type: "ack", id: command.id, status: "done" });
          return;
        }
        runCount += 1;
        const turn = runCount;
        m.send({ type: "ack", id: command.id, status: "running" });
        if (turn === 1) {
          await firstJobHold;
          await m.outcome(command.id, {
            status: "done",
            exitCode: 0,
            result: "Pass 1 completed after live steer.",
          });
          m.send({ type: "ack", id: command.id, status: "done" });
          return;
        }
        await m.jobSpec(command.id);
        await m.outcome(command.id, {
          status: "done",
          exitCode: 0,
          result: "Pass 2 completed after resume-by-reply.",
        });
        m.send({ type: "ack", id: command.id, status: "done" });
      },
    });

    try {
      await apiCall(
        "createAccount",
        "POST",
        { projectId: project.id },
        {
          name: "team",
          provider: "claude",
          config: { kind: "subscription" },
          secret: "sk-ant-oat01-e2e-job-session-0000",
        },
      );

      await expect
        .poll(
          async () =>
            (
              await apiCall<{ hosts: string[] }>("listPromptHosts", "GET", {
                projectId: project.id,
              })
            ).hosts,
          { timeout: 30_000 },
        )
        .toEqual(["agent-job-e2e"]);

      // Start a prompt run via API (returns both jobId and roomId).
      const started = await apiCall<{ jobId?: string; roomId?: string }>(
        "runPrompt",
        "POST",
        { projectId: project.id, name: "security-check" },
        {},
      );
      expect(started.jobId).toBeTruthy();
      expect(started.roomId).toBeTruthy();

      // Open `/jobs/:jobId` and confirm it redirects cleanly to `/sessions/:roomId` (even with `chat` OFF!).
      await page.goto(`/${project.slug}/jobs/${started.jobId}`);
      await page.waitForURL(`**/${project.slug}/sessions/${started.roomId}`, {
        timeout: 20_000,
      });

      // While job #1 is running, steer it live with a message + file attachment!
      // The composer says it steers; no notice for an agent that reads the
      // message once its tool call ends (#Q5884).
      await expect(
        page.getByTestId("assistant-composer-input"),
      ).toHaveAttribute("placeholder", /^Steer the running job/, {
        timeout: 20_000,
      });
      await expect(page.getByTestId("assistant-steer-notice")).toHaveCount(0);
      await page.getByTestId("assistant-file-input").setInputFiles({
        name: "context.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Extra context for the running job"),
      });
      await expect(
        page.getByTestId("assistant-pending-files").getByText("context.txt"),
      ).toBeVisible({
        timeout: 15_000,
      });
      const input = page.getByTestId("assistant-composer-input");
      await input.fill("Check the attached context file");
      await expect(page.getByTestId("assistant-composer-send")).toBeEnabled({
        timeout: 15_000,
      });
      await input.press("Enter");

      await expect
        .poll(() => jobMessages.length, { timeout: 20_000 })
        .toBeGreaterThanOrEqual(1);
      expect(jobMessages[0]).toContain("Check the attached context file");
      expect(jobMessages[0]).toContain("chat_attachment_get");

      await expect(page.getByTestId("ai-chat-thread")).toContainText(
        "Pass 1 completed after live steer.",
        { timeout: 20_000 },
      );

      // Reply after the Job session succeeded to resume in the same session room!
      await expect(input).toHaveAttribute("placeholder", /^Reply to resume/, {
        timeout: 15_000,
      });
      await input.fill("Run one final verification pass");
      await input.press("Enter");

      await expect(page.getByTestId("ai-chat-thread")).toContainText(
        "Pass 2 completed after resume-by-reply.",
        { timeout: 20_000 },
      );
      expect(page.url()).toContain(
        `/${project.slug}/sessions/${started.roomId}`,
      );

      // The links sent before #Q6705 say `/agents`: they still open the
      // session, with their query.
      await page.goto(`/${project.slug}/agents/${started.roomId}?land=12`);
      await page.waitForURL(
        `**/${project.slug}/sessions/${started.roomId}?land=12`,
      );
      await expect(page.getByTestId("ai-chat-thread")).toContainText(
        "Pass 2 completed after resume-by-reply.",
        { timeout: 20_000 },
      );
      await page.goto(`/${project.slug}/agents`);
      await page.waitForURL(`**/${project.slug}/sessions`);
    } finally {
      releaseFirstJob();
      await host.close();
    }
  });
});
