import { DialogProvider } from "@alepha/ui";
import { ElementReferenceRegistry, I18n } from "@lore/core/web";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { afterEach, describe, it } from "vitest";

import type { ChatMessageResource } from "../../../schemas/index.ts";
import { BotUiRegistry } from "../services/BotUiRegistry.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import { ToolTrace } from "../services/toolTrace.ts";
import ChatMessageRow from "./ChatMessageRow.tsx";

const AGENT = crypto.randomUUID();

/**
 * The page a mention chip links to.
 */
class Routes {
  members = $page({
    name: "projectSettingsMembers",
    path: "/:projectSlug/settings/members",
    component: () => null,
  });
}

const answer = (
  extra: Partial<ChatMessageResource> = {},
): ChatMessageResource => ({
  id: crypto.randomUUID(),
  roomId: crypto.randomUUID(),
  createdAt: "2026-11-23T12:00:00.000Z",
  agent: "jarvis",
  agentId: AGENT,
  agentName: "Jarvis",
  body: "All checked.",
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
  ...extra,
});

/**
 * A project agent's answer in the room (#E170, #Q4198): its name, its
 * pixel sprite (#Q5811), and the agent badge, read from the agent's row,
 * so a renamed or deleted agent's past answers still show who it was.
 */
describe("ChatMessageRow, an agent's answer", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    message: ChatMessageResource,
    author: string,
    extraProps: {
      continued?: boolean;
      canReport?: boolean;
      agent?: { mentioner: string };
      user?: {
        id: string;
        username?: string;
        firstName?: string;
        lastName?: string;
        email?: string;
      };
    } = {},
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    // What `LoreViewer` reads, injected before the container locks.
    alepha.inject(ElementReferenceRegistry);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ToolTrace);
    alepha.inject(BotUiRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ChatMessageRow
            message={message}
            author={author}
            user={extraProps.user}
            continued={extraProps.continued ?? false}
            mentionsMe={false}
            projectId={1}
            projectSlug="acme"
            handles={[{ name: "jarvis" }]}
            canEdit={false}
            canDelete={false}
            canReport={extraProps.canReport}
            onEdit={async () => true}
            onDelete={async () => {}}
            nameOf={() => ""}
            agent={
              extraProps.agent && {
                mentioner: extraProps.agent.mentioner,
                deciding: false,
                onDecide: () => {},
              }
            }
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("offers to report a finished answer, not one being written", async ({
    expect,
  }) => {
    await mount(answer(), "Jarvis", { canReport: true });
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    expect((await screen.findByTestId("report-dialog")).textContent).toContain(
      "Report this message",
    );
    // A reason first.
    expect(
      (screen.getByTestId("report-submit") as HTMLButtonElement).disabled,
    ).toBe(true);
    cleanup();
    await alepha?.stop();

    await mount(
      answer({ agentRun: { status: "running", mentionerId: AGENT } }),
      "Jarvis",
      { canReport: true },
    );
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
  });

  it("shows the agent's name, its sprite and the robot mark", async ({
    expect,
  }) => {
    await mount(answer(), "Jarvis");

    expect(screen.getByText("Jarvis")).toBeTruthy();
    // A small icon named "Bot" (#Q5262), no longer a pill reading "agent".
    const mark = screen.getByRole("img", { name: "Bot" });
    expect(mark.getAttribute("title")).toBe("Bot");
    expect(screen.queryByText("agent")).toBeNull();
    expect(screen.getByTestId("bot-sprite")).toBeTruthy();
    expect(screen.getByTestId("bot-avatar").querySelector("img")).toBeNull();
  });

  it("drops the trace of a deleted answer, and keeps it on a standing one (#Q5894)", async ({
    expect,
  }) => {
    const run = {
      status: "done",
      mentionerId: crypto.randomUUID(),
      tools: [{ name: "quest_get", state: "done" }],
    } as ChatMessageResource["agentRun"];

    await mount(answer({ agentRun: run }), "Jarvis", {
      agent: { mentioner: "Alice" },
    });
    expect(screen.queryByTestId("bot-trace")).not.toBeNull();
    cleanup();
    await alepha?.stop();

    await mount(
      answer({
        body: "",
        agentRun: run,
        deletedAt: "2026-11-23T12:05:00.000Z",
      }),
      "Jarvis",
      { agent: { mentioner: "Alice" } },
    );
    expect(screen.queryByTestId("bot-trace")).toBeNull();
    expect(screen.getByText("This message was deleted.")).toBeTruthy();
  });

  it("draws the sprite the agent picked (#Q5811)", async ({ expect }) => {
    await mount(answer({ agentSprite: "hoot" }), "Jarvis");

    expect(screen.getByTestId("bot-sprite").getAttribute("data-sprite")).toBe(
      "hoot",
    );
  });

  it("keeps a deleted agent's name and picture on its past answers", async ({
    expect,
  }) => {
    // A deleted agent's row is kept: the server still names it.
    await mount(answer({ agentName: "Old Jarvis" }), "Old Jarvis");

    expect(screen.getByText("Old Jarvis")).toBeTruthy();
    expect(screen.getByTestId("bot-sprite")).toBeTruthy();
  });

  it("draws the built-in agent with its own sprite (#Q5811)", async ({
    expect,
  }) => {
    await mount(
      answer({ agent: "lore", agentId: undefined, agentName: undefined }),
      "Lore",
    );

    expect(screen.getByText("Lore")).toBeTruthy();
    const avatar = screen.getByTestId("bot-avatar");
    expect(avatar.getAttribute("data-builtin")).toBe("lore");
    expect(avatar.querySelector("img")).toBeNull();
    expect(screen.getByTestId("bot-sprite").getAttribute("data-sprite")).toBe(
      "lore",
    );
  });

  it("renders a mention of an agent as a mention chip", async ({ expect }) => {
    await mount(
      answer({
        agent: undefined,
        agentId: undefined,
        agentName: undefined,
        authorId: crypto.randomUUID(),
        body: "@jarvis time to check",
      }),
      "Ada",
    );

    const chip = screen.getByText("@jarvis");
    expect(chip.closest("a")?.getAttribute("href")).toContain("?mention=");
  });

  it("renders clock time with exact datetime tooltip instead of relative TimeAgo (#Q5620)", async ({
    expect,
  }) => {
    await mount(answer({ createdAt: "2026-11-23T12:34:00.000Z" }), "Jarvis");

    const time = screen.getByTestId("chat-message-time");
    expect(time.textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(time.textContent).not.toContain("ago");
    expect(time.getAttribute("title")).toContain("2026");
    expect(screen.queryByTestId("chat-message-hover-time")).toBeNull();
  });

  it("renders a hover clock timestamp in the left gutter on continued rows (#Q5620)", async ({
    expect,
  }) => {
    await mount(answer({ createdAt: "2026-11-23T12:49:00.000Z" }), "Jarvis", {
      continued: true,
    });

    expect(screen.queryByTestId("chat-message-time")).toBeNull();
    const hoverTime = screen.getByTestId("chat-message-hover-time");
    expect(hoverTime.textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(hoverTime.getAttribute("title")).toContain("2026");
    expect(hoverTime.className).toContain("opacity-0");
    expect(hoverTime.className).toContain("group-hover:opacity-100");
    expect(hoverTime.className).toContain("group-focus-within:opacity-100");
    expect(hoverTime.className).toContain("tabular-nums");
  });

  it("renders (edited) inline inside the paragraph at a smaller muted size with edit-time tooltip (#Q5653)", async ({
    expect,
  }) => {
    await mount(
      answer({
        agent: undefined,
        agentId: undefined,
        agentName: undefined,
        authorId: crypto.randomUUID(),
        body: "Updated message text",
        editedAt: "2026-11-23T13:15:00.000Z",
      }),
      "Ada",
    );

    const edited = screen.getByTestId("chat-message-edited");
    expect(edited.textContent).toBe("(edited)");
    expect(edited.className).toContain("text-[10px]");
    expect(edited.className).toContain("text-muted-foreground");
    expect(edited.className).toContain("select-none");
    expect(edited.getAttribute("title")).toContain("2026");

    // Must sit inline inside the rendered paragraph, not as a block sibling.
    const paragraph = edited.closest("p");
    expect(paragraph).not.toBeNull();
    expect(paragraph?.textContent).toBe("Updated message text(edited)");
  });

  it("places (edited) inline at the end of the last paragraph for multi-paragraph messages (#Q5653)", async ({
    expect,
  }) => {
    await mount(
      answer({
        agent: undefined,
        agentId: undefined,
        agentName: undefined,
        authorId: crypto.randomUUID(),
        body: "Ping\n\ninstant message :-)",
        editedAt: "2026-11-23T13:15:00.000Z",
      }),
      "Ada",
    );

    const edited = screen.getByTestId("chat-message-edited");
    const paragraphs = Array.from(
      document.querySelectorAll('[data-slot="markdown-view"] p'),
    );
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]!.textContent).toBe("Ping");
    expect(paragraphs[1]!.contains(edited)).toBe(true);
    expect(paragraphs[1]!.textContent).toBe("instant message :-)(edited)");
  });

  it("places (edited) cleanly below non-paragraph trailing blocks such as code fences, lists, and blockquotes (#Q5653)", async ({
    expect,
  }) => {
    for (const body of [
      "```ts\nconst x = 1;\n```",
      "- first\n- second",
      "> quoted line",
    ]) {
      cleanup();
      await alepha?.stop();
      alepha = undefined;

      await mount(
        answer({
          agent: undefined,
          agentId: undefined,
          agentName: undefined,
          authorId: crypto.randomUUID(),
          body,
          editedAt: "2026-11-23T13:15:00.000Z",
        }),
        "Ada",
      );

      const edited = screen.getByTestId("chat-message-edited");
      expect(edited.closest("pre")).toBeNull();
      expect(edited.closest("ul")).toBeNull();
      expect(edited.closest("blockquote")).toBeNull();
      expect(
        edited.closest('[data-slot="markdown-trailing-block"]'),
      ).not.toBeNull();
    }
  });

  it("renders (edited) cleanly on attachment-only messages with an empty body (#Q5653)", async ({
    expect,
  }) => {
    await mount(
      answer({
        agent: undefined,
        agentId: undefined,
        agentName: undefined,
        authorId: crypto.randomUUID(),
        body: "",
        editedAt: "2026-11-23T13:15:00.000Z",
        attachments: [
          {
            id: crypto.randomUUID(),
            name: "diagram.png",
            mimeType: "image/png",
            size: 1234,
            url: "/api/files/diagram.png",
          },
        ],
      }),
      "Ada",
    );

    const edited = screen.getByTestId("chat-message-edited");
    expect(edited.textContent).toBe("(edited)");
    expect(edited.getAttribute("title")).toContain("2026");
  });

  it("pins the bot avatar and its trigger to the top of tall multi-line messages (#Q5660)", async ({
    expect,
  }) => {
    const tallBody = Array.from(
      { length: 6 },
      (_, idx) =>
        `Paragraph ${idx + 1} with enough content to span multiple lines.`,
    ).join("\n\n");

    await mount(answer({ body: tallBody }), "Jarvis");
    const botGutter = screen.getByTestId("chat-message-gutter");
    const botTrigger = screen.getByTestId("chat-message-bot-avatar-trigger");
    expect(botGutter.className).toContain("items-start");
    expect(botGutter.className).toContain("pt-0.5");
    expect(botGutter.contains(botTrigger)).toBe(true);
  });

  it("pins the user avatar and its trigger to the top of tall multi-line messages (#Q5660)", async ({
    expect,
  }) => {
    const tallBody = Array.from(
      { length: 6 },
      (_, idx) =>
        `Paragraph ${idx + 1} with enough content to span multiple lines.`,
    ).join("\n\n");
    const userId = crypto.randomUUID();
    await mount(
      answer({
        agent: undefined,
        agentId: undefined,
        agentName: undefined,
        authorId: userId,
        body: tallBody,
      }),
      "Ada",
      {
        user: {
          id: userId,
          username: "ada",
          firstName: "Ada",
          lastName: "Lovelace",
        },
      },
    );
    const userGutter = screen.getByTestId("chat-message-gutter");
    const userTrigger = screen.getByTestId("chat-message-user-avatar-trigger");
    expect(userGutter.className).toContain("items-start");
    expect(userGutter.className).toContain("pt-0.5");
    expect(userGutter.contains(userTrigger)).toBe(true);
  });

  it("keeps continued-message hover timestamps aligned to the first line without top avatar padding (#Q5660)", async ({
    expect,
  }) => {
    const tallBody = Array.from(
      { length: 4 },
      (_, idx) =>
        `Paragraph ${idx + 1} with enough content to span multiple lines.`,
    ).join("\n\n");

    await mount(answer({ body: tallBody }), "Jarvis", { continued: true });
    const continuedGutter = screen.getByTestId("chat-message-gutter");
    const hoverTime = screen.getByTestId("chat-message-hover-time");
    expect(continuedGutter.className).toContain("items-start");
    expect(continuedGutter.className).not.toContain("pt-0.5");
    expect(continuedGutter.contains(hoverTime)).toBe(true);
  });
});
