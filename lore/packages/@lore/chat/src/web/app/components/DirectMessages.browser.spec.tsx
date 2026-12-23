import { SidebarProvider } from "@alepha/ui";
import {
  I18n,
  type ProjectUser,
  SpeechRecognitionProvider,
  ComposerTrayRegistry,
} from "@lore/core/web";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { ChatRoomResource } from "../../../schemas/index.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import Conversation from "./Conversation.tsx";
import NewDirectMessageDialog from "./NewDirectMessageDialog.tsx";
import RoomList from "./RoomList.tsx";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const HOUR = 60 * 60 * 1000;

const alice: ProjectUser = {
  id: "00000000-0000-4000-8000-000000000001",
  firstName: "Alice",
  lastName: "Martin",
  username: "alice",
};
const bob: ProjectUser = {
  id: "00000000-0000-4000-8000-000000000002",
  firstName: "Bob",
  lastName: "Chen",
  username: "bob",
};
const carol: ProjectUser = {
  id: "00000000-0000-4000-8000-000000000003",
  firstName: "Carol",
  lastName: "Diaz",
  username: "carol",
};

const directRoom = (
  user: ProjectUser,
  options: { lastAt?: number; createdAt?: number; archived?: boolean } = {},
): ChatRoomResource => ({
  id: crypto.randomUUID(),
  projectId: 1,
  name: `dm-${user.id.slice(0, 8)}`,
  private: true,
  direct: { userId: user.id, handle: user.username ?? undefined },
  createdAt: new Date(options.createdAt ?? NOW - 48 * HOUR).toISOString(),
  memberCount: 2,
  joined: true,
  notifyLevel: "mentions",
  ...(options.archived
    ? { archivedAt: new Date(NOW - HOUR).toISOString() }
    : {}),
  ...(options.lastAt !== undefined
    ? {
        lastMessage: {
          id: crypto.randomUUID(),
          createdAt: new Date(options.lastAt).toISOString(),
          preview: "hello",
        },
      }
    : {}),
});

const publicRoom = (name: string): ChatRoomResource => ({
  id: crypto.randomUUID(),
  projectId: 1,
  name,
  private: false,
  createdAt: new Date(NOW - 72 * HOUR).toISOString(),
  memberCount: 3,
  joined: true,
});

describe("Direct messages UI (#Q5589)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(SpeechRecognitionProvider);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    // The tray above the composer reads it (#Q5880).
    alepha.inject(ComposerTrayRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    return alepha;
  };

  it("shows the Direct messages group even with no rows when the reader can write, and hides it when read-only with no rows", async ({
    expect,
  }) => {
    const a = await boot();
    const general = publicRoom("general");

    const { rerender } = render(
      <AlephaContext.Provider value={a}>
        <SidebarProvider>
          <RoomList
            rooms={[general]}
            unread={new Map()}
            users={[alice, bob]}
            canOpenDirect
            onNewDirect={() => {}}
            onOpen={() => {}}
          />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    expect(screen.getByTestId("chat-direct-group")).toBeTruthy();
    expect(screen.getByTestId("chat-new-direct")).toBeTruthy();
    expect(screen.queryAllByTestId("chat-direct-row")).toHaveLength(0);

    rerender(
      <AlephaContext.Provider value={a}>
        <SidebarProvider>
          <RoomList
            rooms={[general]}
            unread={new Map()}
            users={[alice, bob]}
            canOpenDirect={false}
            onOpen={() => {}}
          />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    expect(screen.queryByTestId("chat-direct-group")).toBeNull();
  });

  it("orders direct message rows last message first, marks active row and red unread badge", async ({
    expect,
  }) => {
    const a = await boot();
    const general = publicRoom("general");
    const olderDm = directRoom(bob, { lastAt: NOW - 5 * HOUR });
    const newerDm = directRoom(carol, { lastAt: NOW - HOUR });
    const opened: string[] = [];

    render(
      <AlephaContext.Provider value={a}>
        <SidebarProvider>
          <RoomList
            rooms={[general, olderDm, newerDm]}
            unread={new Map([[newerDm.id, { unread: 3, mentions: 3 }]])}
            users={[alice, bob, carol]}
            selectedId={olderDm.id}
            canOpenDirect
            onNewDirect={() => {}}
            onOpen={(r) => opened.push(r.id)}
          />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    // Direct rooms stay out of the Rooms list.
    expect(screen.getAllByTestId("chat-room-row")).toHaveLength(1);

    // Ordered last message first: Carol then Bob.
    const rows = screen.getAllByTestId("chat-direct-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("Carol Diaz");
    expect(rows[0]!.textContent).toContain("3");
    expect(rows[1]!.textContent).toContain("Bob Chen");

    // Selected direct row carries data-active (Project tiles style).
    expect(rows[1]!.hasAttribute("data-active")).toBe(true);
    expect(rows[0]!.hasAttribute("data-active")).toBe(false);

    // Unread count renders as plain borderless, backgroundless danger text (#Q5627).
    expect(rows[0]!.querySelector('[data-slot="badge"]')).toBeNull();
    const count = rows[0]!.querySelector('[data-testid="chat-unread-count"]');
    expect(count?.textContent).toBe("3");
    expect(count?.getAttribute("data-tone")).toBe("danger");
    expect(count?.className).toContain("text-danger-text");
    expect(count?.className).toContain("tabular-nums");

    fireEvent.click(rows[0]!);
    expect(opened).toEqual([newerDm.id]);
  });

  it("blocks from a direct message's menu, and shows the blocked person's conversation with Unblock in place of the composer (#Q6166)", async ({
    expect,
  }) => {
    const a = await boot();
    const dm = directRoom(bob);
    const done: string[] = [];

    render(
      <AlephaContext.Provider value={a}>
        <SidebarProvider>
          <RoomList
            rooms={[dm]}
            unread={new Map()}
            users={[alice, bob]}
            selectedId={dm.id}
            onOpen={() => {}}
            actionsFor={(room) => [
              {
                key: "block",
                label: "Block",
                destructive: true,
                onSelect: () => done.push(`block ${room.direct!.userId}`),
              },
            ]}
          />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );
    const menu = screen.getByTestId("chat-room-actions");
    expect(menu.getAttribute("aria-label")).toContain("Bob Chen");
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Block" }));
    cleanup();

    render(
      <AlephaContext.Provider value={a}>
        <Conversation
          room={dm}
          projectId={1}
          projectSlug="acme"
          me={alice.id}
          users={[alice, bob]}
          members={[alice.id, bob.id]}
          messages={[]}
          hasMore={false}
          loading={false}
          canWrite
          canManage={false}
          candidates={[]}
          onEdit={async () => true}
          onDelete={async () => {}}
          onReact={() => {}}
          onDecide={() => {}}
          agentLabels={{}}
          onUpload={async () => undefined}
          typing={[bob.id]}
          onTyping={() => {}}
          onLoadOlder={() => {}}
          onSend={async () => true}
          onUnblock={() => done.push("unblock")}
        />
      </AlephaContext.Provider>,
    );
    expect(screen.queryByTestId("chat-composer")).toBeNull();
    expect(screen.getByTestId("chat-typing-line").textContent).toBe("");
    expect(screen.getByTestId("chat-blocked-notice").textContent).toContain(
      "You blocked Bob Chen.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Unblock" }));
    expect(done).toEqual([`block ${bob.id}`, "unblock"]);
  });

  it("renders the member picker dialog with member avatars and muted joined dates (#Q5615)", async ({
    expect,
  }) => {
    const a = await boot();
    render(
      <AlephaContext.Provider value={a}>
        <NewDirectMessageDialog
          open
          onOpenChange={() => {}}
          members={[
            { ...bob, joinedAt: "2026-03-14T10:00:00.000Z" },
            { ...carol, joinedAt: "2026-06-02T10:00:00.000Z" },
          ]}
          busy={false}
          onPick={async () => true}
        />
      </AlephaContext.Provider>,
    );

    expect(screen.getByText("New message")).toBeTruthy();
    expect(screen.getByTestId("chat-new-direct-form")).toBeTruthy();

    const trigger = screen.getByRole("combobox");
    fireEvent.click(trigger);

    const bobOption = await screen.findByText("Bob Chen");
    const bobItem = bobOption.closest('[role="option"]')!;
    expect(bobItem.querySelector(".rounded-full")?.textContent).toBe("BC");
    expect(
      bobItem.querySelector(".text-muted-foreground.text-xs")?.textContent,
    ).toMatch(/Joined\s+Mar 14, 2026/);

    const carolOption = await screen.findByText("Carol Diaz");
    const carolItem = carolOption.closest('[role="option"]')!;
    expect(carolItem.querySelector(".rounded-full")?.textContent).toBe("CD");
    expect(
      carolItem.querySelector(".text-muted-foreground.text-xs")?.textContent,
    ).toMatch(/Joined\s+Jun 2, 2026/);
  });

  it("adapts Conversation header, composer placeholder, notifications bell, and archived state for direct rooms", async ({
    expect,
  }) => {
    const a = await boot();
    const dm = directRoom(bob);

    const { rerender } = render(
      <AlephaContext.Provider value={a}>
        <Conversation
          room={dm}
          projectId={1}
          projectSlug="acme"
          me={alice.id}
          users={[alice, bob]}
          members={[alice.id, bob.id]}
          messages={[]}
          hasMore={false}
          loading={false}
          canWrite
          canManage={false}
          candidates={[]}
          onEdit={async () => true}
          onDelete={async () => {}}
          onReact={() => {}}
          onDecide={() => {}}
          agentLabels={{}}
          onUpload={async () => undefined}
          typing={[]}
          onTyping={() => {}}
          onLoadOlder={() => {}}
          onSend={async () => true}
          onNotify={() => {}}
          roomActions={[]}
        />
      </AlephaContext.Provider>,
    );

    // Header shows display name with avatar initials, never `#dm-...`.
    const title = screen.getByTestId("chat-room-title");
    expect(title.textContent).toContain("Bob Chen");
    expect(title.textContent).toContain("BC");
    expect(title.textContent).not.toContain("dm-");
    expect(title.querySelector("svg")).toBeNull();

    // Composer placeholder names the person.
    const input = screen.getByTestId("chat-composer") as HTMLTextAreaElement;
    expect(input.placeholder).toBe("Message Bob Chen");

    // Notifications bell stays; room `...` menu is absent.
    expect(screen.getByTestId("chat-room-notify")).toBeTruthy();
    expect(screen.queryByTestId("chat-room-menu")).toBeNull();

    // Archived direct room (other member left) is read-only.
    const archivedDm = directRoom(bob, { archived: true });
    rerender(
      <AlephaContext.Provider value={a}>
        <Conversation
          room={archivedDm}
          projectId={1}
          projectSlug="acme"
          me={alice.id}
          users={[alice, bob]}
          members={[alice.id, bob.id]}
          messages={[]}
          hasMore={false}
          loading={false}
          canWrite
          canManage={false}
          candidates={[]}
          onEdit={async () => true}
          onDelete={async () => {}}
          onReact={() => {}}
          onDecide={() => {}}
          agentLabels={{}}
          onUpload={async () => undefined}
          typing={[]}
          onTyping={() => {}}
          onLoadOlder={() => {}}
          onSend={async () => true}
          onNotify={() => {}}
          roomActions={[]}
        />
      </AlephaContext.Provider>,
    );

    expect(screen.queryByTestId("chat-composer")).toBeNull();
    expect(
      screen.getByText(
        "This member left the project: the conversation stays readable and takes no new messages.",
      ),
    ).toBeTruthy();
  });
});
