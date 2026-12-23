import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
  ProjectUserCard,
  type ProjectUser,
  UserCardActionRegistry,
  UserCardBlockAction,
} from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import * as reactRouter from "alepha/react/router";
import { ReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type {
  BotResource,
  ChatMessageResource,
} from "../../../schemas/index.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import BotCard from "./BotCard.tsx";
import ChatMessageRow from "./ChatMessageRow.tsx";
import UserCardDirectMessageAction from "./UserCardDirectMessageAction.tsx";

const ALICE: ProjectUser = {
  id: "00000000-0000-4000-8000-000000000001",
  firstName: "Alice",
  lastName: "Martin",
  username: "alice",
  rank: "Owner",
  joinedAt: "2026-01-10T10:00:00.000Z",
};

const BOB: ProjectUser = {
  id: "00000000-0000-4000-8000-000000000002",
  firstName: "Bob",
  lastName: "Chen",
  username: "bob",
  rank: "Member",
  joinedAt: "2026-03-14T10:00:00.000Z",
};

const CUSTOM_BOT: BotResource = {
  id: "00000000-0000-4000-8000-000000000099",
  handle: "reviewer",
  name: "Reviewer",
  builtin: false,
  sprite: "inky",
  model: "claude-sonnet-4",
  agentAccountName: "team-claude",
  source: "read",
  tools: ["quest_list", "quest_get", "folio_get"],
  memoryFolioShortId: 42,
};

const BUILTIN_LORE: BotResource = {
  id: "lore",
  handle: "lore",
  name: "Lore",
  builtin: true,
  sprite: "lore",
  source: "read",
};

const Renderer = (reactRouter as any).ReactBrowserRendererProvider;

class UnmountingRenderer extends Renderer {
  public unmount(): void {
    (this as any).root?.unmount();
    (this as any).root = undefined;
  }
}

class RecordingRouter extends ReactRouter<any> {
  public pushed: Array<{ target: string; options?: unknown }> = [];

  public override async push(target: any, options?: any): Promise<any> {
    this.pushed.push({ target: String(target), options });
  }
}

describe("User and Bot profile cards in Chat (#Q5616)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    if (alepha) {
      (alepha.inject(UnmountingRenderer) as UnmountingRenderer).unmount();
      await alepha.stop();
    }
    alepha = undefined;
  });

  const boot = async (
    options: {
      me?: string;
      capabilities?: string[];
      permissions?: string[];
      directCandidates?: string[];
      failCandidates?: boolean;
      onOpenDirect?: (userId: string) => void;
    } = {},
  ) => {
    const opened: string[] = [];
    const blocked = new Set<string>();
    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listChatDirectCandidates: async () => {
            if (options.failCandidates) {
              throw new AlephaError("forbidden");
            }
            return {
              userIds: options.directCandidates ?? [BOB.id],
            };
          },
          listBlockedUsers: async () => ({
            items: [...blocked].map((id) => ({
              id,
              blockedAt: "2026-12-18T10:00:00.000Z",
            })),
          }),
          blockUser: async (input: { params: { userId: string } }) => {
            blocked.add(input.params.userId);
            return { ok: true };
          },
          unblockUser: async (input: { params: { userId: string } }) => {
            blocked.delete(input.params.userId);
            return { ok: true };
          },
          openDirectChatRoom: async ({
            body,
          }: {
            body: { userId: string };
          }) => {
            opened.push(body.userId);
            options.onOpenDirect?.(body.userId);
            return {
              id: "00000000-0000-4000-8000-000000000500",
              projectId: 1,
              name: "dm-bob",
              private: true,
              createdAt: "2026-12-18T10:00:00.000Z",
              memberCount: 2,
              joined: true,
            };
          },
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with({ provide: ReactRouter, use: RecordingRouter })
      .with({ provide: Renderer, use: UnmountingRenderer })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ElementReferenceRegistry);
    alepha.inject(UserCardActionRegistry).register({
      key: "direct-message",
      order: 10,
      component: UserCardDirectMessageAction,
    });
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 1,
        slug: "acme",
        capabilities: (options.capabilities ?? ["plan", "chat"]) as any,
        permissions: options.permissions ?? [
          "chat:read",
          "chat:write",
          "bot:manage",
        ],
      }),
    );
    if (options.me) {
      alepha.store.set(currentUserAtom, { id: options.me } as any);
    }
    return {
      alepha,
      router: alepha.inject(RecordingRouter),
      opened,
      blocked,
    };
  };

  it("opens the User card on clicking avatar or name in ChatMessageRow and opens a DM for another member", async ({
    expect,
  }) => {
    const { alepha: a, router, opened } = await boot({ me: ALICE.id });
    const message: ChatMessageResource = {
      id: "00000000-0000-4000-8000-000000000101",
      roomId: "00000000-0000-4000-8000-000000000201",
      authorId: BOB.id,
      body: "Hello team",
      mentions: [],
      references: [],
      reactions: [],
      attachments: [],
      createdAt: "2026-12-18T10:00:00.000Z",
    };

    render(
      <AlephaContext.Provider value={a}>
        <DialogProvider>
          <ul>
            <ChatMessageRow
              message={message}
              author="Bob Chen"
              user={BOB}
              continued={false}
              mentionsMe={false}
              projectId={1}
              projectSlug="acme"
              handles={[]}
              canEdit={false}
              canDelete={false}
              me={ALICE.id}
              nameOf={() => "Bob Chen"}
              onEdit={async () => true}
              onDelete={async () => {}}
            />
          </ul>
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    // Click avatar trigger -> opens card with Direct Message button
    fireEvent.click(screen.getByTestId("chat-message-user-avatar-trigger"));
    const card = await screen.findByTestId("project-user-card");
    expect(card.textContent).toContain("Bob Chen");
    expect(card.textContent).toContain("@bob");

    const dmButton = await screen.findByTestId("user-card-direct-message");
    fireEvent.click(dmButton);

    await screen.findByTestId("chat-message-user-name-trigger");
    expect(opened).toEqual([BOB.id]);
    expect(router.pushed).toContainEqual({
      target: "projectChatRoom",
      options: { params: { projectSlug: "acme", room: "dm-bob" } },
    });

    // Click author name trigger -> also opens card
    fireEvent.click(screen.getByTestId("chat-message-user-name-trigger"));
    expect(await screen.findByTestId("project-user-card")).toBeTruthy();
  });

  it("hides Direct Message button for self (me), when chat capability is off, or without chat:write", async ({
    expect,
  }) => {
    // 1. Self card: shows You badge, hides Direct Message
    const selfCtx = await boot({ me: ALICE.id });
    render(
      <AlephaContext.Provider value={selfCtx.alepha}>
        <ProjectUserCard user={ALICE}>
          <span>Alice Martin</span>
        </ProjectUserCard>
      </AlephaContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("project-user-trigger"));
    await screen.findByTestId("project-user-card");
    expect(screen.getByTestId("project-user-card-you").textContent).toBe("You");
    expect(screen.queryByTestId("user-card-direct-message")).toBeNull();
    cleanup();
    (selfCtx.alepha.inject(UnmountingRenderer) as UnmountingRenderer).unmount();
    await selfCtx.alepha.stop();

    // 2. Chat disabled: hides Direct Message even for another member
    const noChatCtx = await boot({ me: ALICE.id, capabilities: ["plan"] });
    render(
      <AlephaContext.Provider value={noChatCtx.alepha}>
        <ProjectUserCard user={BOB}>
          <span>Bob Chen</span>
        </ProjectUserCard>
      </AlephaContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("project-user-trigger"));
    await screen.findByTestId("project-user-card");
    expect(screen.queryByTestId("user-card-direct-message")).toBeNull();
    cleanup();
    (
      noChatCtx.alepha.inject(UnmountingRenderer) as UnmountingRenderer
    ).unmount();
    await noChatCtx.alepha.stop();

    // 3. No chat:write permission: hides Direct Message
    const readOnlyCtx = await boot({
      me: ALICE.id,
      permissions: ["chat:read"],
    });
    render(
      <AlephaContext.Provider value={readOnlyCtx.alepha}>
        <ProjectUserCard user={BOB}>
          <span>Bob Chen</span>
        </ProjectUserCard>
      </AlephaContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("project-user-trigger"));
    await screen.findByTestId("project-user-card");
    expect(screen.queryByTestId("user-card-direct-message")).toBeNull();
    cleanup();
    (
      readOnlyCtx.alepha.inject(UnmountingRenderer) as UnmountingRenderer
    ).unmount();
    await readOnlyCtx.alepha.stop();

    // 4. Target excluded or candidates query fails: fails closed (no DM button)
    const failedCtx = await boot({
      me: ALICE.id,
      failCandidates: true,
    });
    render(
      <AlephaContext.Provider value={failedCtx.alepha}>
        <ProjectUserCard user={BOB}>
          <span>Bob Chen</span>
        </ProjectUserCard>
      </AlephaContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("project-user-trigger"));
    await screen.findByTestId("project-user-card");
    expect(screen.queryByTestId("user-card-direct-message")).toBeNull();
  });

  it("blocks another member from their card once confirmed, then unblocks them (#Q6166)", async ({
    expect,
  }) => {
    const { alepha: a, blocked } = await boot({
      me: ALICE.id,
      capabilities: ["plan"],
    });
    a.inject(UserCardActionRegistry).register({
      key: "block",
      order: 90,
      component: UserCardBlockAction,
    });
    render(
      <AlephaContext.Provider value={a}>
        <DialogProvider>
          <ProjectUserCard user={BOB}>
            <span>Bob Chen</span>
          </ProjectUserCard>
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    fireEvent.click(screen.getByTestId("project-user-trigger"));
    fireEvent.click(await screen.findByTestId("user-card-block"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Block Bob Chen?");
    expect(blocked.size).toBe(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Block" }));
    await waitFor(() => expect([...blocked]).toEqual([BOB.id]));
    await waitFor(() =>
      expect(screen.queryByTestId("project-user-card")).toBeNull(),
    );

    fireEvent.click(screen.getByTestId("project-user-trigger"));
    const unblock = await screen.findByRole("button", { name: "Unblock" });
    fireEvent.click(unblock);
    await waitFor(() => expect(blocked.size).toBe(0));
  });

  it("opens Bot card on clicking bot avatar or name for built-in @lore and custom bots", async ({
    expect,
  }) => {
    const { alepha: a, router } = await boot({ me: ALICE.id });

    const { rerender } = render(
      <AlephaContext.Provider value={a}>
        <BotCard
          name="Reviewer"
          handle="reviewer"
          agent={CUSTOM_BOT}
          triggerTestId="custom-bot-trigger"
        >
          <span>Reviewer</span>
        </BotCard>
      </AlephaContext.Provider>,
    );

    fireEvent.click(screen.getByTestId("custom-bot-trigger"));
    const card = await screen.findByTestId("chat-bot-card");
    expect(card.textContent).toContain("Reviewer");
    expect(card.textContent).toContain("@reviewer");
    expect(card.textContent).toContain("claude-sonnet-4");
    expect(card.textContent).toContain("team-claude");
    expect(card.textContent).toContain("3 tools");
    expect(screen.getByTestId("chat-bot-card-memory").textContent).toContain(
      "#F42",
    );

    fireEvent.click(screen.getByTestId("chat-bot-card-manage"));
    expect(router.pushed).toContainEqual({
      target: "projectSettingsBots",
      options: { params: { projectSlug: "acme" } },
    });

    // Single-tool custom bot uses singular label
    rerender(
      <AlephaContext.Provider value={a}>
        <BotCard
          key="single-tool"
          name="Reviewer"
          handle="reviewer"
          agent={{ ...CUSTOM_BOT, tools: ["quest_list"] }}
          triggerTestId="single-tool-bot-trigger"
        >
          <span>Reviewer</span>
        </BotCard>
      </AlephaContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("single-tool-bot-trigger"));
    const singleToolCard = await screen.findByTestId("chat-bot-card");
    expect(singleToolCard.textContent).toContain("1 tool");
    expect(singleToolCard.textContent).not.toContain("1 tools");

    // Built-in @lore bot card
    rerender(
      <AlephaContext.Provider value={a}>
        <BotCard
          key="builtin"
          name="Lore"
          handle="lore"
          builtin
          agent={BUILTIN_LORE}
          triggerTestId="builtin-bot-trigger"
        >
          <span>Lore</span>
        </BotCard>
      </AlephaContext.Provider>,
    );

    fireEvent.click(screen.getByTestId("builtin-bot-trigger"));
    const loreCard = await screen.findByTestId("chat-bot-card");
    expect(loreCard.textContent).toContain("Lore");
    expect(loreCard.textContent).toContain("@lore");
    expect(screen.getByTestId("chat-bot-card-builtin").textContent).toBe(
      "Built-in",
    );
  });
});
