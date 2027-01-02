import { DialogProvider, SidebarProvider, TooltipProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  DOCK_STATUS_KEY,
  DOCK_UNREAD_KEY,
  I18n,
  MemberFeedHub,
} from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import {
  AlephaReactRouter,
  ReactRouter,
  type ReactRouterState,
} from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { ChatRoomResource } from "../../../schemas/index.ts";
import { clearLastRoomHistory } from "../hooks/useChatRooms.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import { ChatRoomLists } from "../services/ChatRoomLists.ts";
import { ChatUnread } from "../services/ChatUnread.ts";
import ChatSidebar from "./ChatSidebar.tsx";

const GENERAL: ChatRoomResource = {
  id: "00000000-0000-4000-8000-000000000001",
  projectId: 1,
  name: "general",
  private: false,
  createdAt: "2026-12-18T12:00:00.000Z",
  memberCount: 2,
  joined: true,
  isDefault: true,
};

const TEMP_ROOM: ChatRoomResource = {
  id: "00000000-0000-4000-8000-000000000002",
  projectId: 1,
  name: "temp-123",
  private: false,
  createdAt: "2026-12-18T12:05:00.000Z",
  memberCount: 1,
  joined: true,
};

const world = {
  rooms: [GENERAL, TEMP_ROOM] as ChatRoomResource[],
  deleted: [] as string[],
};

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      listChatRooms: async () => ({ items: [...world.rooms] }),
      getChatUnreadCounts: async () => ({ items: [] }),
      getProjectUsers: async () => [],
      deleteChatRoom: async (args: { params: { roomId: string } }) => {
        world.deleted.push(args.params.roomId);
        world.rooms = world.rooms.filter((it) => it.id !== args.params.roomId);
        return { ok: true };
      },
    });
  }
}

const makeRouterState = (room?: string): ReactRouterState =>
  ({
    name: room ? "projectChatRoom" : "projectChat",
    url: new URL(
      room
        ? `https://example.app/acme/chat/${room}`
        : "https://example.app/acme/chat",
    ),
    params: room ? { projectSlug: "acme", room } : { projectSlug: "acme" },
    query: {},
    meta: {},
    layers: [],
  }) as unknown as ReactRouterState;

describe("ChatSidebar delete room action (#Q5652)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    clearLastRoomHistory();
    world.rooms = [GENERAL, TEMP_ROOM];
    world.deleted = [];
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    openRoomName: string,
    permissions: string[] = ["chat:read", "chat:write", "chat:manage"],
    me?: string,
  ) => {
    const pushed: Array<{ path: string; options: unknown }> = [];
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(MemberFeedHub)
      .with(ChatRoomLists)
      .with(ChatUnread);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    if (me) {
      alepha.store.set(currentUserAtom, { id: me } as any);
    }
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 1, slug: "acme", permissions }),
    );
    alepha.store.set(
      "alepha.react.router.state",
      makeRouterState(openRoomName),
    );
    const router = alepha.inject(ReactRouter);
    router.push = (async (path: string, options?: unknown) => {
      pushed.push({ path, options });
    }) as typeof router.push;

    render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <DialogProvider>
            <SidebarProvider>
              <ChatSidebar />
            </SidebarProvider>
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    return { alepha, pushed };
  };

  it("offers no action on #general and confirms before deleting another room, updating sidebar and redirecting away from the open room", async ({
    expect,
  }) => {
    const { alepha: a, pushed } = await mount("temp-123");

    await screen.findByText("temp-123");

    // #general, the project's room, offers no action at all (#Q5757):
    // no Leave, Rename, Archive or Delete.
    expect(
      screen.queryByRole("button", { name: "Actions for general" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Actions for temp-123" }),
    ).toBeTruthy();

    // Seed dock unread caches to verify invalidation.
    const cache = a.inject(QueryCache);
    cache.set([DOCK_UNREAD_KEY], { projects: {} });
    cache.set([DOCK_STATUS_KEY], { projects: {} });

    // Open actions on temp-123 and click Delete.
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for temp-123" }),
    );
    const deleteItem = await screen.findByRole("menuitem", { name: "Delete" });
    fireEvent.click(deleteItem);

    // Confirmation dialog explains permanent deletion.
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Delete #temp-123?");
    expect(dialog.textContent).toContain("permanently deleted");

    // Cancelling deletes nothing.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(world.deleted).toEqual([]);

    // Confirming calls deleteChatRoom, removes the room, invalidates dock keys, and navigates to #general.
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for temp-123" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const confirmDialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: "Delete room" }),
    );

    await waitFor(() => {
      expect(world.deleted).toEqual([TEMP_ROOM.id]);
    });
    await waitFor(() => {
      expect(screen.queryByText("temp-123")).toBeNull();
    });
    expect(cache.get([DOCK_UNREAD_KEY])).toBeUndefined();
    expect(cache.get([DOCK_STATUS_KEY])).toBeUndefined();
    expect(pushed).toEqual([
      {
        path: "projectChatRoom",
        options: { params: { projectSlug: "acme", room: "general" } },
      },
    ]);
  });

  it("shows Delete for the room creator even without chat:manage", async ({
    expect,
  }) => {
    world.rooms = [GENERAL, { ...TEMP_ROOM, createdBy: "u-creator" }];
    await mount("temp-123", ["chat:read", "chat:write"], "u-creator");
    await screen.findByText("temp-123");

    fireEvent.click(
      screen.getByRole("button", { name: "Actions for temp-123" }),
    );
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("Delete")).toBeTruthy();
  });

  it("hides Delete for a member who is neither the creator nor chat:manage", async ({
    expect,
  }) => {
    await mount("temp-123", ["chat:read", "chat:write"], "u-other");
    await screen.findByText("temp-123");

    fireEvent.click(
      screen.getByRole("button", { name: "Actions for temp-123" }),
    );
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByText("Delete")).toBeNull();
  });
});
