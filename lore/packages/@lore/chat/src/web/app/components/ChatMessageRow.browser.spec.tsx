import { DialogProvider } from "@alepha/ui";
import { ElementReferenceRegistry, I18n } from "@lore/core/web";
import { render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { afterEach, describe, it } from "vitest";

import type { ChatMessageResource } from "../../../schemas/index.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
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
 * picture or its initials, and the agent badge, read from the agent's row,
 * so a renamed or deleted agent's past answers still show who it was.
 */
describe("ChatMessageRow, an agent's answer", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    message: ChatMessageResource,
    author: string,
    extraProps: { continued?: boolean } = {},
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
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ChatMessageRow
            message={message}
            author={author}
            continued={extraProps.continued ?? false}
            mentionsMe={false}
            projectId={1}
            projectSlug="acme"
            handles={[{ name: "jarvis" }]}
            canEdit={false}
            canDelete={false}
            onEdit={async () => true}
            onDelete={async () => {}}
            nameOf={() => ""}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("shows the agent's name, its initials and the robot mark", async ({
    expect,
  }) => {
    await mount(answer(), "Jarvis");

    expect(screen.getByText("Jarvis")).toBeTruthy();
    // A small icon named "Bot" (#Q5262), no longer a pill reading "agent".
    const mark = screen.getByRole("img", { name: "Bot" });
    expect(mark.getAttribute("title")).toBe("Bot");
    expect(screen.queryByText("agent")).toBeNull();
    expect(screen.getByTestId("chat-agent-initials").textContent).toBe("JA");
  });

  it("draws the agent's picture when it has one", async ({ expect }) => {
    const avatar = crypto.randomUUID();
    await mount(answer({ agentAvatarId: avatar }), "Jarvis");

    const image = screen.getByTestId("chat-agent-avatar").querySelector("img");
    expect(image?.getAttribute("src")).toContain(avatar);
  });

  it("keeps a deleted agent's name and picture on its past answers", async ({
    expect,
  }) => {
    // A deleted agent's row is kept: the server still names it.
    await mount(answer({ agentName: "Old Jarvis" }), "Old Jarvis");

    expect(screen.getByText("Old Jarvis")).toBeTruthy();
    expect(screen.getByTestId("chat-agent-initials").textContent).toBe("OJ");
  });

  it("draws the built-in agent with the default LoreLogo instead of canvas (#Q5621)", async ({
    expect,
  }) => {
    await mount(
      answer({ agent: "lore", agentId: undefined, agentName: undefined }),
      "Lore",
    );

    expect(screen.getByText("Lore")).toBeTruthy();
    expect(screen.queryByTestId("chat-agent-initials")).toBeNull();
    const avatar = screen.getByTestId("chat-agent-avatar");
    expect(avatar.hasAttribute("data-builtin")).toBe(true);
    expect(avatar.querySelector("canvas")).toBeNull();
    const imgs = Array.from(avatar.querySelectorAll("img"));
    expect(imgs.map((img) => img.getAttribute("src"))).toEqual([
      "/logo-512x512-light.png",
      "/logo-512x512.png",
    ]);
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
});
