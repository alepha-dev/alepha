import { DialogProvider, TooltipProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
} from "@lore/core/web";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type {
  ChatRoomFileResource,
  ChatRoomLinkResource,
  ChatRoomResource,
} from "../../../schemas/index.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import RoomMembersPanel from "./RoomMembersPanel.tsx";

const ROOM: ChatRoomResource = {
  id: "00000000-0000-4000-8000-000000000010",
  projectId: 1,
  name: "general",
  private: false,
  joined: true,
  memberCount: 2,
  createdAt: "2026-12-18T10:00:00.000Z",
};

const FILE_1: ChatRoomFileResource = {
  id: "00000000-0000-4000-8000-000000000101",
  name: "design-spec.png",
  mimeType: "image/png",
  size: 2048,
  url: "/api/files/00000000-0000-4000-8000-000000000101",
  messageId: "00000000-0000-4000-8000-000000000201",
  authorId: "user-1",
  createdAt: "2026-12-18T12:00:00.000Z",
};

const FILE_2: ChatRoomFileResource = {
  id: "00000000-0000-4000-8000-000000000102",
  name: "trace.log",
  mimeType: "text/plain",
  size: 512,
  url: "/api/files/00000000-0000-4000-8000-000000000102",
  messageId: "00000000-0000-4000-8000-000000000202",
  authorId: "user-1",
  createdAt: "2026-12-18T11:00:00.000Z",
};

const LINK_1: ChatRoomLinkResource = {
  kind: "quest",
  letter: "Q",
  shortId: 42,
  title: "Ship inspector tabs",
  status: "in_progress",
  messageId: "00000000-0000-4000-8000-000000000203",
  mentionedAt: "2026-12-18T12:30:00.000Z",
};

const LINK_2: ChatRoomLinkResource = {
  kind: "folio",
  letter: "F",
  shortId: 7,
  title: "Chat architecture",
  messageId: "00000000-0000-4000-8000-000000000204",
  mentionedAt: "2026-12-18T11:30:00.000Z",
};

describe("Chat inspector Files and Links tabs (#Q5602)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("loads Files and Links lazily when selected, supports pagination, jumps to messages, and opens references", async ({
    expect,
  }) => {
    const fileCalls: number[] = [];
    const linkCalls: number[] = [];
    const jumpedTo: string[] = [];
    const openedRefs: string[] = [];

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listChatRoomFiles: async ({
            query,
          }: {
            query?: { offset?: number };
          }) => {
            const offset = query?.offset ?? 0;
            fileCalls.push(offset);
            if (offset === 0) return { items: [FILE_1], hasMore: true };
            return { items: [FILE_2], hasMore: false };
          },
          listChatRoomLinks: async ({
            query,
          }: {
            query?: { offset?: number };
          }) => {
            const offset = query?.offset ?? 0;
            linkCalls.push(offset);
            if (offset === 0) return { items: [LINK_1], hasMore: true };
            return { items: [LINK_2], hasMore: false };
          },
        });
      }
    }

    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    const refs = alepha.inject(ElementReferenceRegistry);
    refs.register({
      kind: "quest",
      order: 0,
      brokenKey: "quest-not-found",
      href: (slug, ref) => `/${slug}/quests/${ref.number}`,
      match: () => undefined,
      preview: () => null,
      useReferences: () => ({ refs: [], rows: new Map(), pending: false }),
    });
    refs.register({
      kind: "folio",
      order: 1,
      brokenKey: "folio-not-found",
      href: (slug, ref) => `/${slug}/folios/${ref.number}`,
      match: () => undefined,
      preview: () => null,
      useReferences: () => ({ refs: [], rows: new Map(), pending: false }),
    });
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 1, slug: "acme", title: "Acme" }),
    );

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <DialogProvider>
            <RoomMembersPanel
              room={ROOM}
              projectId={1}
              projectSlug="acme"
              me="user-1"
              canManage={true}
              users={[
                {
                  id: "user-1",
                  username: "ada",
                  firstName: "Ada",
                  lastName: "Lovelace",
                },
              ]}
              members={[{ userId: "user-1" }]}
              onClose={() => {}}
              onJumpToMessage={(id) => jumpedTo.push(id)}
              onOpenReference={(href) => {
                openedRefs.push(href);
                return true;
              }}
            />
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    // Members is active by default; neither Files nor Links has fetched yet.
    expect(view.getByRole("radio", { name: "Members" })).toBeTruthy();
    expect(view.getByRole("radio", { name: "Files" })).toBeTruthy();
    expect(view.getByRole("radio", { name: "Links" })).toBeTruthy();
    expect(fileCalls).toEqual([]);
    expect(linkCalls).toEqual([]);

    // Switch to Files tab: fetches page 1 lazily.
    fireEvent.click(view.getByRole("radio", { name: "Files" }));
    const fileBtn = await view.findByTestId(`chat-room-file-jump-${FILE_1.id}`);
    expect(fileCalls).toEqual([0]);
    expect(linkCalls).toEqual([]);
    expect(fileBtn.textContent).toContain("design-spec.png");
    expect(fileBtn.textContent).toContain("Ada Lovelace");
    expect(
      view.getByTestId(`chat-room-file-open-${FILE_1.id}`).getAttribute("href"),
    ).toBe(FILE_1.url);

    // Clicking a file jumps to its message.
    fireEvent.click(fileBtn);
    expect(jumpedTo).toEqual([FILE_1.messageId]);

    // Pagination loads page 2.
    fireEvent.click(view.getByTestId("chat-room-files-more"));
    await view.findByTestId(`chat-room-file-jump-${FILE_2.id}`);
    expect(fileCalls).toEqual([0, 1]);

    // Switch to Links tab: fetches page 1 lazily.
    fireEvent.click(view.getByRole("radio", { name: "Links" }));
    const linkRow = await view.findByTestId("chat-room-link-Q42");
    expect(linkCalls).toEqual([0]);
    expect(linkRow.textContent).toContain("Ship inspector tabs");
    expect(linkRow.textContent).toContain("#Q42");
    expect(linkRow.textContent).toContain("in progress");

    // Clicking a link opens the reference in the docked inspector pane.
    fireEvent.click(linkRow);
    expect(openedRefs).toEqual(["/acme/quests/42"]);

    // Pagination loads page 2 of links.
    fireEvent.click(view.getByTestId("chat-room-links-more"));
    await waitFor(() => {
      expect(view.getByTestId("chat-room-link-F7")).toBeTruthy();
    });
    expect(linkCalls).toEqual([0, 1]);
  });
});
