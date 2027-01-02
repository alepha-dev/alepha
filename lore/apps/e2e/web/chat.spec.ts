import type { Page } from "@playwright/test";
import {
  scanPageAccessibility,
  waitForHydration,
} from "alepha/testing/playwright";

import { expect, test } from "./_fixtures.ts";
import {
  createProjectViaWizard,
  newUserContext,
  openAccount,
  pickSelectOption,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * The Chat page, end to end (#E161): two members in two browsers, one room,
 * a message that reaches the other side without a reload.
 */
test.describe("Chat", () => {
  test("a message sent in one browser appears live in the other, and the room reads as read", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await registerAndVerify(
      page,
      `chat-owner-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Chat room", {
      capabilities: ["chat"],
    });
    const member = await newUserContext(browser, baseURL!, "chat-member");
    try {
      await inviteAndAccept(page, member, slug);

      await page.goto(`/${slug}/chat`);
      await member.page.goto(`/${slug}/chat/general`);

      // Chat leaves the sidebar as the reader set it: it no longer folds it.
      await expect(page.locator("html")).not.toHaveAttribute(
        "data-sidebar",
        "collapsed",
      );
      for (const side of [page, member.page]) {
        await expect(side.getByTestId("chat-conversation")).toBeVisible();
        await expect(
          side.getByRole("heading", { name: "general" }),
        ).toBeVisible();
      }

      const composer = page.getByTestId("chat-composer");
      await composer.fill("Hello from the owner, see #Q1");
      await composer.press("Enter");
      await expect(composer).toHaveValue("");

      // Live: the member's page was open before the message existed.
      await expect(
        member.page
          .getByTestId("chat-message")
          .filter({ hasText: "Hello from the owner" }),
      ).toBeVisible({ timeout: 15_000 });

      // Shift+Enter breaks the line rather than sending.
      const reply = member.page.getByTestId("chat-composer");
      await reply.fill("first line");
      await reply.press("Shift+Enter");
      await reply.pressSequentially("second line");
      await expect(reply).toHaveValue("first line\nsecond line");
      await reply.press("Enter");
      const twoLines = page
        .getByTestId("chat-message")
        .filter({ hasText: "second line" });
      await expect(twoLines).toBeVisible({ timeout: 15_000 });
      // The line break is kept as typed, not folded into a space.
      await expect(twoLines.locator("br")).toHaveCount(1);

      // The room row is one line, its name with no preview of the newest
      // message, and nothing is unread on the page that has the room open.
      const row = page.locator(
        '[data-testid="chat-room-row"][data-room="general"]',
      );
      await expect(row).toHaveText("general");
      await expect(row.getByText(/unread/)).toHaveCount(0);

      // The @ popup: the member is offered, arrows and Enter insert them.
      const handle = member.email.split("@")[0]!;
      await composer.click();
      await composer.pressSequentially(`ping @${handle.slice(0, 8)}`);
      const popup = page.getByRole("listbox");
      await expect(popup).toBeVisible();
      await expect(composer).toHaveAttribute("aria-expanded", "true");
      expect(
        await scanPageAccessibility(page, {
          include: ['[data-testid="chat-conversation"]'],
        }),
      ).toEqual([]);
      await composer.press("Enter");
      await expect(popup).toHaveCount(0);
      await expect(composer).toHaveValue(`ping @${handle} `);
      await composer.pressSequentially("please look");
      await composer.press("Enter");
      const pinged = member.page
        .getByTestId("chat-message")
        .filter({ hasText: "please look" });
      await expect(pinged).toHaveAttribute("data-mentions-me", "true", {
        timeout: 15_000,
      });

      // The member can see the message before the owner's send has
      // answered. The owner's tab draws its pending copy until the stored
      // message is in, by the live frame or the reply, and never both: the
      // copy goes in the render the stored one appears (#Q5085, #Q5320).
      await expect(
        page.getByTestId("chat-message").filter({ hasText: "please look" }),
      ).toHaveCount(1);
      const mine = page
        .locator('[data-testid="chat-message"]:not([data-pending])')
        .filter({ hasText: "please look" });
      await expect(mine).toHaveCount(1, { timeout: 15_000 });
      await expect(
        page.locator('[data-testid="chat-message"][data-pending="true"]'),
      ).toHaveCount(0, { timeout: 15_000 });

      // Edit, from the message's hover bar, by keyboard: live for the member.
      await mine.hover();
      await mine.getByRole("button", { name: "Edit" }).focus();
      await page.keyboard.press("Enter");
      const editor = page.getByRole("textbox", { name: "Edit message" });
      await expect(editor).toBeFocused();
      await editor.fill("please look again");
      await editor.press("Enter");
      await expect(
        member.page
          .getByTestId("chat-message")
          .filter({ hasText: "please look again" }),
      ).toContainText("(edited)", { timeout: 15_000 });

      // Delete: the row goes for everyone, since nothing replies to it (#Q5894).
      const edited = page
        .getByTestId("chat-message")
        .filter({ hasText: "please look again" });
      await edited.hover();
      await edited.getByRole("button", { name: "Delete" }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Delete" })
        .click();
      await expect(member.page.getByText("please look again")).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(
        member.page.getByText("This message was deleted."),
      ).toHaveCount(0);

      // A reaction from the member shows under the owner's message, live.
      const hello = member.page
        .getByTestId("chat-message")
        .filter({ hasText: "Hello from the owner" });
      await hello.hover();
      await hello.getByRole("button", { name: "Add a reaction" }).click();
      await member.page.getByRole("button", { name: "👍" }).click();
      await expect(
        page
          .getByTestId("chat-message")
          .filter({ hasText: "Hello from the owner" })
          .getByTestId("chat-reactions"),
      ).toContainText("👍 1", { timeout: 15_000 });

      // A file, picked and sent with no text, opens for the other member.
      await page.getByTestId("chat-file-input").setInputFiles({
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("release notes"),
      });
      await expect(page.getByTestId("chat-pending-files")).toContainText(
        "notes.txt",
      );
      await composer.press("Enter");
      const link = member.page.getByRole("link", { name: "notes.txt" });
      await expect(link).toBeVisible({ timeout: 15_000 });
      const href = await link.getAttribute("href");
      const served = await member.page.request.get(href!);
      expect(served.status()).toBe(200);

      // Away from Chat, the mode switch's Chat segment counts what arrives, live.
      await member.page.goto(`/${slug}`);
      await waitForHydration(member.page);
      const chatSegment = member.page
        .getByTestId("project-mode-switch")
        .getByRole("link", { name: /^Chat/ });
      await expect(chatSegment).toBeVisible();
      await expect(async () => {
        await composer.fill("badge check");
        await composer.press("Enter");
        await expect(chatSegment).toContainText(/\d/, { timeout: 3_000 });
      }).toPass({ timeout: 30_000 });

      // Back in the room, the owner typing shows under the conversation.
      await member.page.goto(`/${slug}/chat/general`);
      await expect(member.page.getByTestId("chat-conversation")).toBeVisible();
      // Typed until it shows: the member's socket may still be connecting
      // when the first key goes, and a page tells the room at most every
      // 3 s, so one key alone can be missed.
      await expect(async () => {
        await composer.pressSequentially("t");
        await expect(member.page.getByTestId("chat-typing")).toContainText(
          "is typing",
          { timeout: 1_500 },
        );
      }).toPass({ timeout: 30_000 });

      // A phone shows the list and the conversation as two screens.
      await member.page.setViewportSize({ width: 390, height: 800 });
      await member.page.goto(`/${slug}/chat`);
      await expect(member.page.getByTestId("chat-room-list")).toBeVisible();
      await expect(member.page.getByTestId("chat-conversation")).toHaveCount(0);
      await member.page
        .locator('[data-testid="chat-room-row"][data-room="general"]')
        .click();
      await expect(member.page.getByTestId("chat-conversation")).toBeVisible();
      await member.page.getByRole("button", { name: "Back to rooms" }).click();
      await expect(member.page.getByTestId("chat-room-list")).toBeVisible();
    } finally {
      await member.ctx.close();
    }
  });

  test("a reply quotes the message it answers and pings its author, live, and follows its edit and its deletion (#Q5991)", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await registerAndVerify(
      page,
      `chat-reply-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Chat replies", {
      capabilities: ["chat"],
    });
    const member = await newUserContext(browser, baseURL!, "chat-replier");
    try {
      await inviteAndAccept(page, member, slug);
      await page.goto(`/${slug}/chat/general`);
      await member.page.goto(`/${slug}/chat/general`);
      const rowOf = (side: Page, text: string) =>
        side
          .locator('[data-testid="chat-message"]:not([data-pending])')
          .filter({ hasText: text });
      const say = async (side: Page, text: string) => {
        const composer = side.getByTestId("chat-composer");
        await composer.fill(text);
        await composer.press("Enter");
        await expect(composer).toHaveValue("");
      };

      await say(member.page, "Is the **release** out?");
      const question = rowOf(page, "Is the release out?");
      await expect(question).toBeVisible({ timeout: 15_000 });
      await question.hover();
      await question.getByRole("button", { name: "Reply" }).click();
      await expect(page.getByTestId("chat-reply-bar")).toContainText(
        "Replying to",
      );
      await expect(page.getByTestId("chat-reply-ping")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(page.getByTestId("chat-composer")).toBeFocused();
      expect(
        await scanPageAccessibility(page, {
          include: ['[data-testid="chat-conversation"]'],
        }),
      ).toEqual([]);
      await say(page, "Shipped this morning");
      await expect(page.getByTestId("chat-reply-bar")).toHaveCount(0);

      // The member reads the quoted line and is pinged.
      const reply = rowOf(member.page, "Shipped this morning");
      const quote = reply.getByTestId("chat-reply-line");
      await expect(quote).toContainText("Is the release out?", {
        timeout: 15_000,
      });
      await expect(reply).toHaveAttribute("data-mentions-me", "true");
      expect(
        await scanPageAccessibility(member.page, {
          include: ['[data-testid="chat-conversation"]'],
        }),
      ).toEqual([]);

      // The quoted line leads to the original.
      await reply.getByTestId("chat-reply-jump").click();
      await expect(
        member.page.locator('[data-testid="chat-message"][data-highlighted]'),
      ).toContainText("Is the release out?");

      // Edited, then deleted: the owner's quoted line follows.
      const mine = rowOf(member.page, "Is the release out?").first();
      await mine.hover();
      await mine.getByRole("button", { name: "Edit" }).click();
      const editor = member.page.getByRole("textbox", { name: "Edit message" });
      await editor.fill("Is 1.6 out?");
      await editor.press("Enter");
      const ownersQuote = rowOf(page, "Shipped this morning").getByTestId(
        "chat-reply-line",
      );
      await expect(ownersQuote).toContainText("Is 1.6 out?", {
        timeout: 15_000,
      });

      // A quiet reply, by the switch.
      const first = rowOf(page, "Is 1.6 out?").first();
      await first.hover();
      await first.getByRole("button", { name: "Reply" }).click();
      await page.getByTestId("chat-reply-ping").click();
      await say(page, "Notes to follow");
      const quiet = rowOf(member.page, "Notes to follow");
      await expect(quiet).toBeVisible({ timeout: 15_000 });
      await expect(quiet).not.toHaveAttribute("data-mentions-me", "true");

      const edited = rowOf(member.page, "Is 1.6 out?").first();
      await edited.hover();
      await edited.getByRole("button", { name: "Delete" }).click();
      await member.page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Delete" })
        .click();
      await expect(ownersQuote).toHaveText("Message deleted", {
        timeout: 15_000,
      });
    } finally {
      await member.ctx.close();
    }
  });

  test("on a touch screen, a tap shows a message's actions (#Q5991)", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    await registerAndVerify(
      page,
      `chat-touch-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Chat touch", {
      capabilities: ["chat"],
    });
    const phone = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      storageState: await page.context().storageState(),
    });
    try {
      const touch = await phone.newPage();
      await touch.goto(`/${slug}/chat/general`);
      await waitForHydration(touch);
      const composer = touch.getByTestId("chat-composer");
      const send = async (text: string) => {
        await composer.fill(text);
        await touch.getByTestId("chat-composer-send").tap();
        await expect(composer).toHaveValue("");
      };
      const rowOf = (text: string) =>
        touch
          .locator('[data-testid="chat-message"]:not([data-pending])')
          .filter({ hasText: text });
      await send("Tap me");
      const row = rowOf("Tap me");
      const actions = row.getByTestId("chat-message-actions");
      await expect(actions).toHaveCSS("opacity", "0");

      await row.getByText("Tap me").tap();
      await expect(actions).toHaveCSS("opacity", "1");
      await actions.getByRole("button", { name: "Add a reaction" }).tap();
      await touch.getByRole("button", { name: "👍" }).tap();
      await expect(row.getByTestId("chat-reactions")).toContainText("👍 1");

      await row.getByText("Tap me").tap();
      await actions.getByRole("button", { name: "Edit" }).tap();
      // The row reads "Tap me" no more: its words are in the editor.
      await touch.getByRole("textbox", { name: "Edit message" }).fill("Tapped");
      await touch.getByRole("button", { name: "Save" }).tap();
      const edited = rowOf("Tapped");
      await expect(edited).toContainText("(edited)");

      await edited.getByText("Tapped").tap();
      await edited.getByRole("button", { name: "Reply" }).tap();
      await expect(touch.getByTestId("chat-reply-bar")).toBeVisible();
      await expect(composer).toBeFocused();
      await send("Answered");
      await expect(
        rowOf("Answered").getByTestId("chat-reply-line"),
      ).toContainText("Tapped");

      // A tap elsewhere hides it.
      const answer = rowOf("Answered");
      await answer.getByText("Answered").tap();
      const bar = answer.getByTestId("chat-message-actions");
      await expect(bar).toHaveCSS("opacity", "1");
      await touch.getByTestId("chat-room-title").tap();
      await expect(bar).toHaveCSS("opacity", "0");

      await answer.getByText("Answered").tap();
      await bar.getByRole("button", { name: "Delete" }).tap();
      await touch
        .getByRole("alertdialog")
        .getByRole("button", { name: "Delete" })
        .tap();
      await expect(rowOf("Answered")).toHaveCount(0);
    } finally {
      await phone.close();
    }
  });

  test("a private room is seen by its members only, and an invite brings it to the member live", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await registerAndVerify(
      page,
      `chat-private-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Chat private", {
      capabilities: ["chat"],
    });
    const member = await newUserContext(browser, baseURL!, "chat-invitee");
    try {
      await inviteAndAccept(page, member, slug);
      await page.goto(`/${slug}/chat`);
      await member.page.goto(`/${slug}/chat`);
      const secretRow = (side: Page) =>
        side.locator('[data-testid="chat-room-row"][data-room="secret"]');

      // The + above the list: a name, and the Visibility Private (#Q4484).
      await page.getByTestId("chat-new-room").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Name").fill("secret");
      await expect(page.getByTestId("chat-new-room-visibility")).toContainText(
        "Public",
      );
      await pickSelectOption(page, "chat-new-room-visibility", "Private");
      await dialog.getByRole("button", { name: "Create room" }).click();
      await page.waitForURL(`**/${slug}/chat/secret`);
      await expect(secretRow(page)).toBeVisible();

      // Not a member: the room does not exist for them.
      await expect(
        member.page.locator(
          '[data-testid="chat-room-row"][data-room="general"]',
        ),
      ).toBeVisible();
      await expect(secretRow(member.page)).toHaveCount(0);
      // Nor by its URL.
      await member.page.goto(`/${slug}/chat/secret`);
      await expect(
        member.page.getByText("This room does not exist, or it is private."),
      ).toBeVisible();
      await member.page.goto(`/${slug}/chat`);

      // The inspector is open by default from 1280px (or opens via its rail
      // when collapsed). Its + opens the invite dialog (#Q4267, #Q5578), and
      // their list shows the invite at once.
      const panel = page.getByTestId("chat-room-panel");
      if (!(await panel.isVisible())) {
        await page.getByTestId("chat-inspector-rail").click();
      }
      await expect(panel).toBeVisible();
      await panel.getByTestId("chat-room-invite").click();
      const invite = page.getByTestId("chat-room-invite-form");
      await invite.getByRole("combobox", { name: "Member" }).click();
      await page.getByRole("option").first().click();
      await invite.getByRole("button", { name: "Invite" }).click();
      await expect(invite).toHaveCount(0);
      await expect(
        panel.getByTestId("chat-room-members").locator("li"),
      ).toHaveCount(2);
      await expect(secretRow(member.page)).toBeVisible({ timeout: 15_000 });

      // Reading it, they receive what is said there.
      await secretRow(member.page).click();
      await page.getByTestId("chat-composer").fill("members only");
      await page.getByTestId("chat-composer").press("Enter");
      await expect(
        member.page
          .getByTestId("chat-message")
          .filter({ hasText: "members only" }),
      ).toBeVisible({
        timeout: 15_000,
      });

      // Removed while reading it: it is gone at once, and so is what follows.
      await panel.getByRole("button", { name: "Remove" }).click();
      await expect(secretRow(member.page)).toHaveCount(0, { timeout: 15_000 });
      await expect(
        member.page.getByText("This room does not exist, or it is private."),
      ).toBeVisible({ timeout: 15_000 });
      await page.getByTestId("chat-composer").fill("after you left");
      await page.getByTestId("chat-composer").press("Enter");
      await expect(
        page.getByTestId("chat-message").filter({ hasText: "after you left" }),
      ).toBeVisible();
      await member.page.waitForTimeout(1_000);
      await expect(
        member.page
          .getByTestId("chat-message")
          .filter({ hasText: "after you left" }),
      ).toHaveCount(0);

      // The room list shows only what one can see: the private room the
      // member left is gone from it.
      await member.page.goto(`/${slug}/chat/general`);
      const list = member.page.getByTestId("chat-room-list");
      await expect(
        list.locator('[data-testid="chat-room-row"][data-room="general"]'),
      ).toBeVisible();
      await expect(
        list.locator('[data-testid="chat-room-row"][data-room="secret"]'),
      ).toHaveCount(0);
    } finally {
      await member.ctx.close();
    }
  });

  // #Q6933: no frame reaches a page whose socket is not open yet, and none is
  // replayed once it is.
  test("a message sent before the live feed's first connection shows once it connects", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await registerAndVerify(
      page,
      `chat-owner-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Chat late feed", {
      capabilities: ["chat"],
    });
    const member = await newUserContext(browser, baseURL!, "chat-member");
    try {
      await inviteAndAccept(page, member, slug);
      await page.goto(`/${slug}/chat/general`);
      const send = async (body: string) => {
        await page.getByTestId("chat-composer").fill(body);
        await page.getByTestId("chat-composer").press("Enter");
        await expect(page.getByTestId("chat-composer")).toHaveValue("");
      };
      await send("said before");

      // The member's socket stays connecting until the spec lets it through.
      let connect: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        connect = resolve;
      });
      await member.page.routeWebSocket(/\/ws\/feed/, async (socket) => {
        await held;
        socket.connectToServer();
      });
      await member.page.goto(`/${slug}/chat/general`);
      const messages = member.page.getByTestId("chat-message");
      await expect(messages.filter({ hasText: "said before" })).toBeVisible();

      await send("said too early");
      // Longer than a prompt connection takes, and nothing came.
      await member.page.waitForTimeout(1_000);
      await expect(messages.filter({ hasText: "said too early" })).toHaveCount(
        0,
      );

      connect();
      await expect(messages.filter({ hasText: "said too early" })).toBeVisible({
        timeout: 15_000,
      });

      // And the feed is live from there.
      await send("said live");
      await expect(messages.filter({ hasText: "said live" })).toBeVisible({
        timeout: 15_000,
      });
    } finally {
      await member.ctx.close();
    }
  });

  test("a mention reaches the member's bell, linking to the room", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await registerAndVerify(
      page,
      `chat-mention-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Chat mention", {
      capabilities: ["chat"],
    });
    const member = await newUserContext(browser, baseURL!, "chat-named");
    try {
      await inviteAndAccept(page, member, slug);
      // Away from Chat: the bell is how they hear of it.
      await member.page.goto(`/${slug}`);

      await page.goto(`/${slug}/chat/general`);
      const composer = page.getByTestId("chat-composer");
      // Picked from the @ popup, as a person would.
      await composer.click();
      await composer.pressSequentially("@chat-named");
      await expect(page.getByRole("listbox")).toBeVisible();
      await composer.press("Enter");
      await composer.pressSequentially("please review");
      await composer.press("Enter");

      await expect(async () => {
        const hrefs = await member.page.evaluate(async () => {
          const r = await fetch("/api/inbox", { credentials: "include" });
          const page = (await r.json()) as { items?: { href?: string }[] };
          return (page.items ?? []).map((it) => it.href);
        });
        expect(hrefs).toContain(`/${slug}/chat/general`);
      }).toPass({ timeout: 60_000 });
    } finally {
      await member.ctx.close();
    }
  });

  test("with AI off, the header has no assistant button and chat still works", async ({
    page,
  }) => {
    await registerAndVerify(
      page,
      `chat-no-ai-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Chat no AI", {
      capabilities: ["chat"],
    });
    await page.goto(`/${slug}/chat/general`);
    await expect(page.getByTestId("chat-conversation")).toBeVisible();
    await expect(page.getByTestId("assistant-button")).toHaveCount(0);
  });

  test("direct messages open between two members, count live on the Chat segment, and stay hidden from a third member (#Q5589)", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    await registerAndVerify(
      page,
      `chat-dm-a-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Chat DM", {
      capabilities: ["chat"],
    });
    const memberB = await newUserContext(browser, baseURL!, "chat-dm-b");
    const memberC = await newUserContext(browser, baseURL!, "chat-dm-c");
    try {
      await inviteAndAccept(page, memberB, slug);
      await inviteAndAccept(page, memberC, slug);

      // B and C sit in Project mode.
      await memberB.page.goto(`/${slug}`);
      await waitForHydration(memberB.page);
      await memberC.page.goto(`/${slug}`);
      await waitForHydration(memberC.page);

      // A opens a direct message to B via the + button under Direct messages.
      await page.goto(`/${slug}/chat/general`);
      await page.getByTestId("chat-new-direct").click();
      const form = page.getByTestId("chat-new-direct-form");
      await expect(form).toBeVisible();
      await form.getByRole("combobox", { name: "Member" }).click();
      const bOption = page.getByRole("option", { name: /chat-dm-b/i }).first();
      await expect(bOption).toContainText(/Joined/i);
      const bLabel =
        (
          await bOption.locator("span.truncate").first().textContent()
        )?.trim() ?? "chat-dm-b";
      await bOption.click();
      await form.getByRole("button", { name: /^message$/i }).click();

      // A lands in the direct room; header and composer name B.
      await expect(page.getByTestId("chat-room-title")).toContainText(bLabel);
      const composer = page.getByTestId("chat-composer");
      await composer.fill("Private hello for B");
      await composer.press("Enter");
      await expect(
        page
          .getByTestId("chat-message")
          .filter({ hasText: "Private hello for B" }),
      ).toBeVisible({ timeout: 15_000 });

      // B's Chat segment counts it live while away from Chat.
      const bChatSegment = memberB.page
        .getByTestId("project-mode-switch")
        .getByRole("link", { name: /^Chat/ });
      await expect(bChatSegment).toContainText("@1", { timeout: 20_000 });

      // B opens Chat mode and sees the direct row live under Direct messages.
      await bChatSegment.click();
      const bDirectRow = memberB.page.getByTestId("chat-direct-row");
      await expect(bDirectRow).toHaveCount(1, { timeout: 15_000 });
      await bDirectRow.first().click();
      await expect(
        memberB.page
          .getByTestId("chat-message")
          .filter({ hasText: "Private hello for B" }),
      ).toBeVisible({ timeout: 15_000 });

      // C sees neither a count nor any direct message row.
      const cChatSegment = memberC.page
        .getByTestId("project-mode-switch")
        .getByRole("link", { name: /^Chat/ });
      await expect(cChatSegment).not.toContainText(/\d/);
      await cChatSegment.click();
      await expect(memberC.page.getByTestId("chat-direct-row")).toHaveCount(0);
    } finally {
      await memberB.ctx.close();
      await memberC.ctx.close();
    }
  });

  test("switching from Chat to Project or Agents leaves Chat without bouncing back (#Q5604)", async ({
    page,
  }) => {
    await registerAndVerify(
      page,
      `chat-mode-switch-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Chat mode switch", {
      capabilities: ["chat"],
    });

    // Expose Agents mode alongside Project and Chat by scripting the
    // assistant status/list endpoints (no connected host machine in e2e).
    const scripted: Record<string, unknown> = {
      getAssistantStatus: { enabled: true, allowed: true },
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
    await page.route("**/api/_batch**", async (route) => {
      const calls = (route.request().postDataJSON() ?? []) as Array<{
        action: string;
      }>;
      if (!calls.some((call) => call.action in scripted)) {
        return route.continue();
      }
      const forward = calls.filter((call) => !(call.action in scripted));
      let response: Awaited<ReturnType<typeof route.fetch>> | undefined;
      let forwarded: Array<Record<string, unknown>> = [];
      if (forward.length > 0) {
        try {
          response = await route.fetch({ postData: JSON.stringify(forward) });
          forwarded = (await response.json()) as Array<Record<string, unknown>>;
        } catch {
          return;
        }
      }
      const results = calls.map((call) =>
        call.action in scripted
          ? { action: call.action, status: 200, data: scripted[call.action] }
          : (forwarded.shift() ?? {}),
      );
      await route
        .fulfill(response ? { response, json: results } : { json: results })
        .catch(() => {});
    });

    await page.goto(`/${slug}`);
    await waitForHydration(page);

    const modeSwitch = page.getByTestId("project-mode-switch");
    const projectTab = modeSwitch.getByRole("link", { name: /^Project/ });
    const chatTab = modeSwitch.getByRole("link", { name: /^Chat/ });
    const agentsTab = modeSwitch.getByRole("link", { name: /^Bots/ });
    await expect(agentsTab).toBeVisible({ timeout: 15_000 });

    // Enter Chat: desktop `/chat` redirects into `/chat/general`.
    await chatTab.click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/chat/general$`));
    await expect(page.getByTestId("chat-conversation")).toBeVisible();

    // Switch back to Project: must leave `/chat/general` and stay on Project.
    await projectTab.click();
    await expect(page).toHaveURL(new RegExp(`/${slug}$`));
    await expect(projectTab).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("chat-conversation")).toHaveCount(0);

    // Return to Chat, then switch directly to Agents.
    await chatTab.click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/chat/general$`));
    await expect(page.getByTestId("chat-conversation")).toBeVisible();

    await agentsTab.click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/sessions/new$`));
    await expect(agentsTab).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("chat-conversation")).toHaveCount(0);
  });
});

/**
 * The invite/accept block of `inbox.spec.ts`.
 */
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
